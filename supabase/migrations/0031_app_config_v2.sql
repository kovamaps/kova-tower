-- Migration 0031: app controls Config v2 (Kova OTA Updates plan, T2). DRAFT: not applied anywhere yet.
--
-- The contract is docs/app-controls-contract.md, section "1b. Config v2". In short, four new public.app_config
-- rows that only v2 builds read (older builds ignore unknown keys, as the contract has always said), a revision
-- history of every config write with one-call rollback, and server-side checks of the new rows' shape:
--
--   1. public.app_config_revisions: one row per change to an app_config value (who: the admin's account id and
--      the API role or database login it came through; when; key; previous value; new value; and which revision
--      a rollback undid). Written only by a trigger on app_config, for every
--      writer (Tower's saves, admin_config_rollback, migrations run as the owner, the service role), so the
--      history has no gaps. A write that leaves the value unchanged (a description edit, a Save with nothing
--      changed) adds no row. Append-only: inserts only from that trigger, no updates, no deletes. changed_by is
--      a plain account id, like admin_audit_log.actor, so it survives the account's deletion. Admins (any role, viewers included: every value is
--      public anyway) read it through RLS; anon and signed-in non-admins read nothing. Tower's audit log keeps
--      its config_added / config_changed / config_removed rows as before; a rollback adds config_rolled_back.
--   2. Validation of the four v2 rows (rules_v2, endpoints, min_build, latest_build) in a BEFORE trigger, with
--      errcode 22023 and a message Tower shows as is. v1 rows' values are never checked here (their behaviour is
--      exactly as before); the one thing the trigger refuses on every row is changing a key (Tower never does,
--      and a rename would slip a row past these checks). A write that leaves a v2 value unchanged is not
--      re-checked, and a rule already stored is not re-checked against the features row (so removing a feature
--      switch from features never makes rules_v2 unsaveable). min_build may not be above latest_build on the
--      same platform, and a minimum needs a latest build on that platform (so latest_build cannot be cleared or
--      deleted under one, and the v2 rows cannot be deleted through the API at all) (so a mistyped minimum is always compared
--      with something), checked against the other row under a transaction lock so two concurrent saves cannot
--      each pass alone (supabase/tests/0031_build_gate_race_test.sh).
--   3. public.admin_config_rollback(revision_id, restore, expected_latest): editors and owners (the same
--      admin_can_write() check as the "Admins write app config" policy). Puts a key back to the value before
--      ('previous', the default) or after ('new') a revision. The restored value goes through the same checks,
--      and the rollback is itself recorded as a new revision (rollback_of = the revision it used) plus a
--      config_rolled_back audit row. expected_latest, when given, refuses (40001) if the key changed since Tower
--      showed it. It restores any key, v1 included, with no confirmation of its own: Tower must ask the same
--      questions before calling it as before saving that key (maintenance on, a minimum above the latest
--      release). A key restored after it was removed comes back without its description.
--   4. The four v2 rows, inserted only if absent and inert: no rules, no endpoint overrides, no build gates.
--      Nothing changes for any app until someone edits them in Tower.
--
-- Not changed: every existing app_config row, its grants and policies (anon reads key and value; editors and
-- owners write), the audit trigger, the released_versions guard. No column, table or function an app reads
-- changes. Config never carries secrets: rule values are booleans, endpoint URLs have no query string.
--
-- Apply after 0027 (needs kova_private, its role helpers and its reviewed grant list, which names
-- admin_config_rollback), as the database owner. It does not depend on 0028-0030 (file order puts it after them).
-- Production's 0027 predates the admin_config_rollback entry: re-run the current 0027 afterwards (and 0030 after
-- that, if applied), see docs/security-migration.md step 13. Rerunnable: rows that exist are left as they are.
-- Rollback: supabase/rollback/0031_app_config_v2_rollback.sql.
begin;

do $$ begin
    if to_regprocedure('kova_private.api_grants()') is null or to_regprocedure('public.admin_can_write()') is null then
        raise exception '0031 needs 0027 (security hardening) applied first' using errcode = '55000';
    end if;
end $$;

-- ===========================================================================================
-- 1. Revision history
-- ===========================================================================================
create table if not exists public.app_config_revisions (
    id bigint generated always as identity primary key,
    key text not null check (key ~ '^[a-z][a-z0-9_]{0,59}$'),
    op text not null check (op in ('added', 'changed', 'removed')),
    previous_value jsonb,
    new_value jsonb,
    changed_by uuid,
    -- The JWT role (authenticated, service_role) or, with no JWT, the database login (a migration, the SQL editor).
    changed_via text not null default session_user,
    changed_at timestamptz not null default now(),
    rollback_of bigint references public.app_config_revisions (id),
    constraint app_config_revisions_values check (
        case op when 'added' then previous_value is null and new_value is not null
                when 'changed' then previous_value is not null and new_value is not null
                else previous_value is not null and new_value is null end)
);
-- Earlier drafts of this file: changed_via added, changed_by no longer tied to auth.users.
alter table public.app_config_revisions add column if not exists changed_via text not null default session_user;
alter table public.app_config_revisions drop constraint if exists app_config_revisions_changed_by_fkey;
create index if not exists app_config_revisions_key_idx on public.app_config_revisions (key, id desc);
comment on table public.app_config_revisions is
    'Every change to an app_config value (migration 0031). Written only by the app_config_revision trigger; append-only. Rollback: admin_config_rollback().';

alter table public.app_config_revisions enable row level security;
revoke all on public.app_config_revisions from public, anon, authenticated, service_role;
grant select on public.app_config_revisions to authenticated, service_role;
do $$ declare s text := pg_get_serial_sequence('public.app_config_revisions', 'id'); begin
    execute format('revoke all on sequence %s from public, anon, authenticated, service_role', s);
end $$;
drop policy if exists "Admins read config revisions" on public.app_config_revisions;
create policy "Admins read config revisions" on public.app_config_revisions for select to authenticated
    using ((select public.is_admin()));

-- Append-only, also for the owner and the service role: rows come only from the trigger below (one level of
-- trigger nesting deeper than a direct insert); no updates or deletes. DROP TABLE and TRUNCATE (owner only) are
-- not row operations.
create or replace function kova_private.app_config_revisions_append_only()
returns trigger language plpgsql set search_path = ''
as $$
begin
    if tg_op = 'INSERT' and pg_trigger_depth() > 1 then return new; end if;
    raise exception 'Config revisions are append-only (written by the app_config trigger)' using errcode = '42501';
end $$;
drop trigger if exists append_only on public.app_config_revisions;
create trigger append_only before insert or update or delete on public.app_config_revisions
    for each row execute function kova_private.app_config_revisions_append_only();

-- One revision per value change, whoever writes. admin_config_rollback marks its own write through the
-- transaction-local setting kova.config_rollback_of; a value naming a revision of another key is ignored.
create or replace function kova_private.app_config_revision()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare k text := coalesce(new.key, old.key); rb text := current_setting('kova.config_rollback_of', true); rb_id bigint;
begin
    if tg_op = 'UPDATE' and new.value is not distinct from old.value then return null; end if;
    if rb ~ '^[0-9]{1,18}$' then
        select r.id into rb_id from public.app_config_revisions r where r.id = rb::bigint and r.key = k;
    end if;
    insert into public.app_config_revisions (key, op, previous_value, new_value, changed_by, changed_via, rollback_of)
    values (k, case tg_op when 'INSERT' then 'added' when 'UPDATE' then 'changed' else 'removed' end,
            case when tg_op <> 'INSERT' then old.value end, case when tg_op <> 'DELETE' then new.value end,
            auth.uid(), coalesce(nullif(auth.role(), ''), session_user::text), rb_id);
    return null;
end $$;
drop trigger if exists app_config_revision on public.app_config;
create trigger app_config_revision after insert or update or delete on public.app_config
    for each row execute function kova_private.app_config_revision();

-- ===========================================================================================
-- 2. Shape checks for the v2 rows (docs/app-controls-contract.md, section 1b)
-- ===========================================================================================
-- Keep these lists identical to the contract and to js/config-v2.js (tests/config-v2.test.mjs and
-- supabase/tests/0031_app_config_v2_test.sql run the same cases through both).
-- New-behaviour switches (rule keys "enable.<name>"): off unless a rule turns them on.
create or replace function kova_private.config_v2_new_switches()
returns text[] language sql immutable set search_path = ''
as $$ select array['steer_confirmed_reports', 'google_proxy_fallback'] $$;
-- Endpoint names an app may be pointed elsewhere for.
create or replace function kova_private.config_v2_endpoint_names()
returns text[] language sql immutable set search_path = ''
as $$ select array['google_proxy', 'mta_proxy'] $$;
-- The only URLs an endpoint may hold: https, a host on the apps' compiled allowlist, no port, user, query or
-- fragment, a plain path. The apps apply the same pattern and ignore anything else.
create or replace function kova_private.config_v2_endpoint_pattern()
returns text language sql immutable set search_path = ''
as $$ select '^https://(fbumdslhguoytlhlrkyr\.supabase\.co)(/[A-Za-z0-9._~/-]*)?$'::text $$;

-- A JSON integer (written without a decimal point or sign) between lo and hi.
create or replace function kova_private.config_v2_int_ok(v jsonb, lo bigint, hi bigint)
returns boolean language sql immutable set search_path = ''
as $$ select case when jsonb_typeof(v) = 'number' and v::text ~ '^[0-9]{1,10}$' then (v::text)::bigint between lo and hi else false end $$;

-- Null when (key, value) is a valid v2 row, else the reason. features is the current value of the features row
-- (a new rule's "features.<name>" must name one of its switches); previous is the value being replaced, whose
-- rules are not re-checked against features. Keys other than the four v2 ones are always valid.
drop function if exists kova_private.app_config_v2_error(text, jsonb, jsonb);
create or replace function kova_private.app_config_v2_error(cfg_key text, val jsonb, features jsonb, previous jsonb default null)
returns text language plpgsql immutable set search_path = ''
as $$
declare
    r jsonb; i integer := 0; extra text; sw text; lo jsonb; hi jsonb; plat text; ep record; p text;
    int_max constant bigint := 2147483647;
begin
    if cfg_key = 'rules_v2' then
        if jsonb_typeof(val) is distinct from 'object' then return 'rules_v2 must be an object: {"schema": 1, "rules": [...]}'; end if;
        select string_agg(x, ', ' order by x) into extra from jsonb_object_keys(val) x where x not in ('schema', 'rules');
        if extra is not null then return format('rules_v2 has unknown fields: %s', extra); end if;
        if jsonb_typeof(val->'schema') is distinct from 'number' or val->>'schema' <> '1' then return 'rules_v2.schema must be 1'; end if;
        if jsonb_typeof(val->'rules') is distinct from 'array' then return 'rules_v2.rules must be a list'; end if;
        if jsonb_array_length(val->'rules') > 200 then return 'rules_v2 holds at most 200 rules'; end if;
        -- Measured as Postgres prints jsonb (a space after each ':' and ','); js/config-v2.js counts the same way.
        if octet_length(val::text) > 65536 then return 'rules_v2 must be at most 64 KB'; end if;
        for r in select e from jsonb_array_elements(val->'rules') e loop
            i := i + 1;
            if jsonb_typeof(r) <> 'object' then return format('Rule %s must be an object', i); end if;
            select string_agg(x, ', ' order by x) into extra from jsonb_object_keys(r) x
             where x not in ('key', 'platform', 'channel', 'min_build', 'max_build', 'rollout_percent', 'value', 'note');
            if extra is not null then return format('Rule %s has unknown fields: %s', i, extra); end if;
            if jsonb_typeof(r->'key') is distinct from 'string' or (r->>'key') !~ '^(features|enable)\.[a-z][a-z0-9_]{0,59}$' then
                return format('Rule %s: key must be "features.<switch>" or "enable.<switch>"', i);
            end if;
            sw := split_part(r->>'key', '.', 2);
            if starts_with(r->>'key', 'features.') then
                if (jsonb_typeof(features) is distinct from 'object' or not (features ? sw))
                   and not (jsonb_typeof(previous->'rules') = 'array' and exists (select 1 from jsonb_array_elements(previous->'rules') o where o = r)) then
                    return format('Rule %s: %s is not a switch in the features control', i, r->>'key');
                end if;
            elsif not (sw = any (kova_private.config_v2_new_switches())) then
                return format('Rule %s: %s is not a known new-behaviour switch (known: %s)', i, r->>'key',
                              array_to_string(kova_private.config_v2_new_switches(), ', '));
            end if;
            if jsonb_typeof(r->'value') is distinct from 'boolean' then return format('Rule %s: value must be true or false', i); end if;
            if coalesce(jsonb_typeof(r->'platform'), 'null') <> 'null'
               and (jsonb_typeof(r->'platform') <> 'string' or (r->>'platform') not in ('ios', 'android', 'web', '*')) then
                return format('Rule %s: platform must be ios, android, web or *', i);
            end if;
            if coalesce(jsonb_typeof(r->'channel'), 'null') <> 'null'
               and (jsonb_typeof(r->'channel') <> 'string' or (r->>'channel') not in ('production', 'beta', 'test', 'dev', '*')) then
                return format('Rule %s: channel must be production, beta, test, dev or *', i);
            end if;
            plat := case when jsonb_typeof(r->'platform') = 'string' and r->>'platform' <> '*' then r->>'platform' end;
            lo := case when coalesce(jsonb_typeof(r->'min_build'), 'null') <> 'null' then r->'min_build' end;
            hi := case when coalesce(jsonb_typeof(r->'max_build'), 'null') <> 'null' then r->'max_build' end;
            if lo is not null and not kova_private.config_v2_int_ok(lo, 0, int_max) then
                return format('Rule %s: min_build must be a whole number from 0 to %s', i, int_max);
            end if;
            if hi is not null and not kova_private.config_v2_int_ok(hi, 0, int_max) then
                return format('Rule %s: max_build must be a whole number from 0 to %s', i, int_max);
            end if;
            if lo is not null and hi is not null and (lo::text)::bigint > (hi::text)::bigint then
                return format('Rule %s: min_build (%s) is above max_build (%s)', i, lo, hi);
            end if;
            if (lo is not null or hi is not null) and plat is null then
                return format('Rule %s: build bounds need a platform (ios, android or web): build numbers differ per platform', i);
            end if;
            if coalesce(jsonb_typeof(r->'rollout_percent'), 'null') <> 'null' and not kova_private.config_v2_int_ok(r->'rollout_percent', 0, 100) then
                return format('Rule %s: rollout_percent must be a whole number from 0 to 100', i);
            end if;
            if coalesce(jsonb_typeof(r->'note'), 'null') <> 'null' and (jsonb_typeof(r->'note') <> 'string' or char_length(r->>'note') > 200) then
                return format('Rule %s: note must be text of at most 200 characters', i);
            end if;
        end loop;
    elsif cfg_key = 'endpoints' then
        if jsonb_typeof(val) is distinct from 'object' then return 'endpoints must be an object: {"<name>": "https://..."}'; end if;
        for ep in select e.key, e.value from jsonb_each(val) e loop
            if not (ep.key = any (kova_private.config_v2_endpoint_names())) then
                return format('endpoints: %s is not a known endpoint (known: %s)', ep.key, array_to_string(kova_private.config_v2_endpoint_names(), ', '));
            end if;
            if jsonb_typeof(ep.value) = 'null' then continue; end if;
            if jsonb_typeof(ep.value) <> 'string' or char_length(ep.value #>> '{}') > 512
               or (ep.value #>> '{}') !~ kova_private.config_v2_endpoint_pattern() then
                return format('endpoints.%s must be null or an https URL on the allowed hosts (no port, user, query or fragment)', ep.key);
            end if;
        end loop;
    elsif cfg_key in ('min_build', 'latest_build') then
        if jsonb_typeof(val) is distinct from 'object' then return format('%s must be an object: {"ios": <build>, "android": <build>, "message": "..."}', cfg_key); end if;
        select string_agg(x, ', ' order by x) into extra from jsonb_object_keys(val) x where x not in ('ios', 'android', 'message');
        if extra is not null then return format('%s has unknown fields: %s', cfg_key, extra); end if;
        foreach p in array array['ios', 'android'] loop
            if coalesce(jsonb_typeof(val->p), 'null') <> 'null' and not kova_private.config_v2_int_ok(val->p, 1, int_max) then
                return format('%s.%s must be null or a whole build number from 1 to %s', cfg_key, p, int_max);
            end if;
        end loop;
        if coalesce(jsonb_typeof(val->'message'), 'null') <> 'null' and (jsonb_typeof(val->'message') <> 'string' or char_length(val->>'message') > 500) then
            return format('%s.message must be text of at most 500 characters', cfg_key);
        end if;
    end if;
    return null;
end $$;

-- Null unless, on some platform, min_build is set while latest_build is not, or min_build is above latest_build.
-- saving: the row being written ('min_build' or 'latest_build'), for a message that says what to do.
drop function if exists kova_private.app_config_build_pair_error(jsonb, jsonb);
create or replace function kova_private.app_config_build_pair_error(min_v jsonb, latest_v jsonb, saving text default 'min_build')
returns text language plpgsql immutable set search_path = ''
as $$
declare p text; lo boolean; hi boolean;
begin
    foreach p in array array['ios', 'android'] loop
        lo := kova_private.config_v2_int_ok(min_v->p, 1, 2147483647);
        hi := kova_private.config_v2_int_ok(latest_v->p, 1, 2147483647);
        if lo and not hi then
            return format('min_build.%s (%s) needs latest_build.%s: %s', p, min_v->>p, p,
                          case when saving = 'latest_build' then 'clear min_build first' else 'set latest_build first' end);
        end if;
        if lo and hi and (min_v->>p)::bigint > (latest_v->>p)::bigint then
            return format('min_build.%s (%s) is above latest_build.%s (%s): %s', p, min_v->>p, p, latest_v->>p,
                          case when saving = 'latest_build' then 'lower min_build first' else 'raise latest_build first' end);
        end if;
    end loop;
    return null;
end $$;

create or replace function kova_private.app_config_v2_check()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare err text;
begin
    -- Deletes: the v2 rows are never deleted through the API (Tower sets them to their inert value instead; a
    -- deleted kill rule would turn a feature back on), and latest_build never while a minimum depends on it.
    -- The database owner may delete the others (the rollback file drops this trigger first anyway).
    if tg_op = 'DELETE' then
        if old.key in ('rules_v2', 'endpoints', 'min_build', 'latest_build') and coalesce(auth.role(), '') <> '' then
            raise exception 'Config v2 controls are not deleted (set % to its inert value instead)', old.key using errcode = '42501';
        end if;
        if old.key = 'latest_build' then
            perform pg_advisory_xact_lock(hashtextextended('kova:app_config:build_gates', 0));
            err := kova_private.app_config_build_pair_error((select c.value from public.app_config c where c.key = 'min_build'), '{}', 'latest_build');
            if err is not null then raise exception '%', err using errcode = '22023'; end if;
        end if;
        return old;
    end if;
    if tg_op = 'UPDATE' and new.key is distinct from old.key then
        raise exception 'An app control''s key cannot be changed (% to %)', old.key, new.key using errcode = '22023';
    end if;
    if new.key not in ('rules_v2', 'endpoints', 'min_build', 'latest_build') then return new; end if;
    if tg_op = 'UPDATE' and new.value is not distinct from old.value then return new; end if;
    err := kova_private.app_config_v2_error(new.key, new.value, (select c.value from public.app_config c where c.key = 'features'),
                                            case when tg_op = 'UPDATE' then old.value end);
    if err is not null then raise exception '%', err using errcode = '22023'; end if;
    if new.key in ('min_build', 'latest_build') then
        -- Serialise build-gate saves; each statement below takes a fresh snapshot (READ COMMITTED, PostgREST's
        -- default), so it sees the other row as committed by whoever held the lock before.
        perform pg_advisory_xact_lock(hashtextextended('kova:app_config:build_gates', 0));
        err := case new.key
            when 'min_build' then kova_private.app_config_build_pair_error(new.value, (select c.value from public.app_config c where c.key = 'latest_build'), 'min_build')
            else kova_private.app_config_build_pair_error((select c.value from public.app_config c where c.key = 'min_build'), new.value, 'latest_build') end;
        if err is not null then raise exception '%', err using errcode = '22023'; end if;
    end if;
    return new;
end $$;
drop trigger if exists app_config_v2_check on public.app_config;
create trigger app_config_v2_check before insert or update or delete on public.app_config
    for each row execute function kova_private.app_config_v2_check();

-- ===========================================================================================
-- 3. Rollback
-- ===========================================================================================
-- restore: 'previous' puts back the value from before the revision (undo that change; the default), 'new' the
-- value it saved (go back to that version). expected_latest: the newest revision id of the key that Tower showed;
-- when given and no longer the newest, nothing changes (40001). A revision whose chosen side is empty (restoring
-- 'previous' of the revision that added the key, or 'new' of one that removed it) is refused: rollback never
-- deletes a control. Returns {revision, key, value, rolled_back, restore}.
create or replace function public.admin_config_rollback(revision_id bigint, restore text default 'previous', expected_latest bigint default null)
returns json language plpgsql security definer set search_path = ''
as $$
declare r public.app_config_revisions; target jsonb; cur jsonb; has_row boolean; latest bigint; new_id bigint;
begin
    if not public.admin_can_write() then raise exception 'Editors and owners only' using errcode = '42501'; end if;
    if restore is null or restore not in ('previous', 'new') then
        raise exception 'restore must be previous or new' using errcode = '22023';
    end if;
    select * into r from public.app_config_revisions where id = revision_id;
    if not found then raise exception 'No config revision %', revision_id using errcode = 'P0002'; end if;
    -- One rollback of a key at a time; the row lock also holds off a Tower save of it until this commits.
    perform pg_advisory_xact_lock(hashtextextended('kova:app_config:rollback:' || r.key, 0));
    select c.value into cur from public.app_config c where c.key = r.key for update;
    has_row := found;
    select max(x.id) into latest from public.app_config_revisions x where x.key = r.key;
    if expected_latest is not null and latest is distinct from expected_latest then
        raise exception '% changed since revision % (newest is %): reload and try again', r.key, expected_latest, latest using errcode = '40001';
    end if;
    target := case restore when 'previous' then r.previous_value else r.new_value end;
    if target is null then
        raise exception 'Revision % % %: there is no % value to restore', r.id, r.op, r.key, restore using errcode = '22023';
    end if;
    if has_row and cur is not distinct from target then
        raise exception '% already has that value', r.key using errcode = '22023';
    end if;
    perform set_config('kova.config_rollback_of', r.id::text, true);
    if has_row then
        update public.app_config set value = target where key = r.key;
    else
        insert into public.app_config (key, value) values (r.key, target);
    end if;
    perform set_config('kova.config_rollback_of', '', true);
    select max(x.id) into new_id from public.app_config_revisions x where x.key = r.key and x.rollback_of = r.id;
    perform public.admin_log('config_rolled_back', 'config', r.key, jsonb_build_object('revision', new_id, 'rolled_back', r.id, 'restore', restore));
    return json_build_object('revision', new_id, 'key', r.key, 'value', target, 'rolled_back', r.id, 'restore', restore);
end $$;
-- On 0027's reviewed list (kova_private.api_grants), so a re-run of 0027 grants it again.
revoke all on function public.admin_config_rollback(bigint, text, bigint) from public, anon, authenticated;
grant execute on function public.admin_config_rollback(bigint, text, bigint) to authenticated, service_role;

-- Internal helpers: never callable by the API roles (0027 also revokes everything in kova_private).
do $$ declare f text; begin
    foreach f in array array['kova_private.app_config_revisions_append_only()', 'kova_private.app_config_revision()',
                             'kova_private.config_v2_new_switches()', 'kova_private.config_v2_endpoint_names()',
                             'kova_private.config_v2_endpoint_pattern()', 'kova_private.config_v2_int_ok(jsonb,bigint,bigint)',
                             'kova_private.app_config_v2_error(text,jsonb,jsonb,jsonb)', 'kova_private.app_config_build_pair_error(jsonb,jsonb,text)',
                             'kova_private.app_config_v2_check()'] loop
        execute format('revoke all on function %s from public, anon, authenticated', f);
    end loop;
end $$;

-- ===========================================================================================
-- 4. The v2 rows, inert: no rules, no endpoint overrides, no build gates. Existing rows are kept.
-- ===========================================================================================
-- Only keys that are missing are offered to the insert: a BEFORE INSERT trigger runs even for rows ON CONFLICT
-- would skip, and the inert seed must never be checked against gates someone has since set.
insert into public.app_config (key, value, description)
select v.key, v.value::jsonb, v.description from (values
    ('rules_v2', '{"schema": 1, "rules": []}',
     'Config v2: targeted rules (platform, build range, channel, rollout %) for feature kill switches and new-behaviour switches. Read by v2 builds only; empty changes nothing. Rule notes are public.'),
    ('endpoints', '{}',
     'Config v2: endpoint overrides (https, allowlisted hosts only). Empty means every app uses its built-in endpoints.'),
    ('min_build', '{"ios": null, "android": null, "message": "Please update Kova Maps to keep using it."}',
     'Config v2: builds below these build numbers (iOS CFBundleVersion, Android versionCode) must update. null: no minimum.'),
    ('latest_build', '{"ios": null, "android": null, "message": "A new version of Kova Maps is available."}',
     'Config v2: builds below these build numbers are offered the update (dismissible). null: no nudge.')
) v(key, value, description)
where not exists (select 1 from public.app_config c where c.key = v.key)
on conflict (key) do nothing;

notify pgrst, 'reload schema';
commit;
