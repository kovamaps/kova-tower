-- Rolls back 0031 (app controls Config v2): the rollback RPC, the two triggers on app_config, the revision
-- history table with everything in it, the helper functions and the four v2 rows (rules_v2, endpoints,
-- min_build, latest_build). Every v1 row, grant, policy and trigger is left exactly as 0031 found it.
-- Safe to re-run. 0027's reviewed list keeps naming public.admin_config_rollback(bigint,text,bigint); a routine
-- missing from the database is skipped there.
--
-- Refuses while a v2 row is doing anything (a rule, an endpoint override or a build gate), because deleting it
-- changes what v2 builds do: a kill rule removed turns that feature back on, a gate removed stops forcing the
-- update. Clear them in Tower first, or, to discard them on purpose, run in the same session first:
--     set kova.rollback_0031_discard = 'on';
-- The revision history is dropped with the table. To keep a copy, export it first, for example:
--     \copy (select * from public.app_config_revisions order by id) to 'app_config_revisions.csv' csv header
begin;

do $$ declare active text; begin
    select string_agg(c.key, ', ' order by c.key) into active from public.app_config c
     where (c.key = 'rules_v2' and coalesce(jsonb_array_length(case when jsonb_typeof(c.value->'rules') = 'array' then c.value->'rules' end), 0) > 0)
        or (c.key = 'endpoints' and jsonb_typeof(c.value) = 'object' and jsonb_strip_nulls(c.value) <> '{}'::jsonb)
        or (c.key in ('min_build', 'latest_build') and jsonb_typeof(c.value) = 'object'
            and (coalesce(jsonb_typeof(c.value->'ios'), 'null') <> 'null' or coalesce(jsonb_typeof(c.value->'android'), 'null') <> 'null'));
    if active is not null and coalesce(current_setting('kova.rollback_0031_discard', true), '') <> 'on' then
        raise exception 'Config v2 rows still in use: %. Clear them in Tower first, or "set kova.rollback_0031_discard = ''on'';" to discard them.', active
            using errcode = '55000';
    elsif active is not null then
        raise warning 'Discarding Config v2 rows still in use: %', active;
    end if;
end $$;

drop function if exists public.admin_config_rollback(bigint, text, bigint);
drop trigger if exists app_config_v2_check on public.app_config;
drop trigger if exists app_config_revision on public.app_config;
-- Run as the owner, so the audit trigger records nothing (it logs admin sessions only).
delete from public.app_config where key in ('rules_v2', 'endpoints', 'min_build', 'latest_build');
drop table if exists public.app_config_revisions;
drop function if exists kova_private.app_config_revisions_append_only();
drop function if exists kova_private.app_config_revision();
drop function if exists kova_private.app_config_v2_check();
drop function if exists kova_private.app_config_build_pair_error(jsonb, jsonb, text);
drop function if exists kova_private.app_config_build_pair_error(jsonb, jsonb);
drop function if exists kova_private.app_config_v2_error(text, jsonb, jsonb, jsonb);
drop function if exists kova_private.app_config_v2_error(text, jsonb, jsonb);
drop function if exists kova_private.config_v2_int_ok(jsonb, bigint, bigint);
drop function if exists kova_private.config_v2_endpoint_pattern();
drop function if exists kova_private.config_v2_endpoint_names();
drop function if exists kova_private.config_v2_new_switches();

do $$ begin
    if to_regclass('public.app_config_revisions') is not null
       or to_regprocedure('public.admin_config_rollback(bigint,text,bigint)') is not null
       or exists (select 1 from pg_trigger where tgrelid = 'public.app_config'::regclass and tgname in ('app_config_v2_check', 'app_config_revision'))
       or exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                   where n.nspname = 'kova_private' and (p.proname like 'config_v2_%' or p.proname in ('app_config_revision', 'app_config_revisions_append_only',
                                                         'app_config_v2_check', 'app_config_v2_error', 'app_config_build_pair_error')))
       or exists (select 1 from public.app_config where key in ('rules_v2', 'endpoints', 'min_build', 'latest_build')) then
        raise exception '0031 rollback left something behind';
    end if;
end $$;

notify pgrst, 'reload schema';
commit;
