-- Rolls back 0030 (traffic report confirmations): public.traffic_reports is 0027's view again, without
-- reporter_count or the count read-back trigger, and the function and index 0030 added go. Run by hand, as the
-- database owner (the role that owns 0027's view). Rerunnable (on a database without 0030 it rebuilds the same 0027
-- view). Run it before any 0027 rollback.
--
-- CREATE OR REPLACE VIEW cannot drop a column, so the view is dropped and made again exactly as 0027 makes it,
-- with its options, its INSTEAD OF triggers (0027's functions, which stay), its comment and its grants, in one
-- transaction: callers never see it missing. No cascade: if anything else had come to depend on the view, the
-- drop fails and nothing changes. iOS falls back to the old column list when reporter_count is missing.
-- (Re-running 0027 has the same effect on the view; this also removes 0030's function and index.)
begin;

do $$ begin
    if to_regclass('kova_private.traffic_reports') is null
       or (select relkind from pg_class where oid = to_regclass('public.traffic_reports')) is distinct from 'v'
       or to_regprocedure('public.traffic_reports_insert()') is null
       or to_regprocedure('public.traffic_reports_delete()') is null then
        raise exception 'This rolls back 0030 on top of 0027; public.traffic_reports is not 0027''s view here';
    end if;
end $$;

drop view public.traffic_reports;
create view public.traffic_reports with (security_barrier = true) as
select r.id,
       case when r.user_id = (select auth.uid()) or (select public.is_admin()) then r.user_id
            else '00000000-0000-0000-0000-000000000000'::uuid end as user_id,
       r.kind, r.latitude, r.longitude, r.created_at
from kova_private.traffic_reports r
where (select auth.uid()) is not null
  and ((select public.is_admin())
       or (r.hidden_at is null
           and (r.user_id = (select auth.uid())
                or (r.created_at > now() - interval '2 hours' and r.created_at <= now() + interval '5 minutes'))));
alter view public.traffic_reports set (security_invoker = false, security_barrier = true);
comment on view public.traffic_reports is 'Traffic reports as each caller may see them (owner-run). Base table: kova_private.traffic_reports. Writes go through INSTEAD OF triggers.';

create trigger traffic_reports_insert instead of insert on public.traffic_reports for each row execute function public.traffic_reports_insert();
create trigger traffic_reports_delete instead of delete on public.traffic_reports for each row execute function public.traffic_reports_delete();

revoke all on public.traffic_reports from public, anon, authenticated;
grant select, insert, delete on public.traffic_reports to authenticated;
grant select on public.traffic_reports to anon;  -- signed-out reads stay an empty list
grant all on public.traffic_reports to service_role;

drop function if exists kova_private.traffic_reports_insert_count();
drop index if exists kova_private.traffic_reports_kind_cell_idx;
drop index if exists kova_private.traffic_reports_kind_recent_idx;  -- an earlier revision's index, if built

-- 0027's shape, checked before committing.
do $$
declare cols text[]; opts text[];
begin
    select array_agg(attname::text order by attnum) into cols
      from pg_attribute where attrelid = 'public.traffic_reports'::regclass and attnum > 0 and not attisdropped;
    if cols is distinct from array['id', 'user_id', 'kind', 'latitude', 'longitude', 'created_at'] then
        raise exception '0030 rollback: unexpected traffic_reports columns %', cols;
    end if;
    select reloptions into opts from pg_class where oid = 'public.traffic_reports'::regclass;
    if not ('security_barrier=true' = any (opts) and 'security_invoker=false' = any (opts)) then
        raise exception '0030 rollback: traffic_reports must be an owner-run security barrier (options %)', opts;
    end if;
    if not has_table_privilege((select relowner from pg_class where oid = 'public.traffic_reports'::regclass), 'kova_private.traffic_reports', 'select') then
        raise exception '0030 rollback: run this as the database owner (the view''s owner cannot read kova_private.traffic_reports)';
    end if;
    if position('00000000-0000-0000-0000-000000000000' in pg_get_viewdef('public.traffic_reports'::regclass)) = 0 then
        raise exception '0030 rollback: traffic_reports must mask other reporters';
    end if;
    if (select array_agg(tgname::text order by tgname) from pg_trigger where tgrelid = 'public.traffic_reports'::regclass and not tgisinternal)
       is distinct from array['traffic_reports_delete', 'traffic_reports_insert'] then
        raise exception '0030 rollback: traffic_reports triggers are not 0027''s';
    end if;
    if not (has_table_privilege('authenticated', 'public.traffic_reports', 'select')
            and has_table_privilege('authenticated', 'public.traffic_reports', 'insert')
            and has_table_privilege('authenticated', 'public.traffic_reports', 'delete')
            and not has_table_privilege('authenticated', 'public.traffic_reports', 'update, truncate, references, trigger')
            and has_table_privilege('anon', 'public.traffic_reports', 'select')
            and not has_table_privilege('anon', 'public.traffic_reports', 'insert, update, delete, truncate, references, trigger')
            and has_table_privilege('service_role', 'public.traffic_reports', 'select')
            and has_table_privilege('service_role', 'public.traffic_reports', 'insert')
            and has_table_privilege('service_role', 'public.traffic_reports', 'delete')
            and not exists (select 1 from pg_class c, aclexplode(c.relacl) a where c.oid = 'public.traffic_reports'::regclass and a.grantee = 0)) then
        raise exception '0030 rollback: traffic_reports grants differ from 0027''s';
    end if;
end $$;

commit;
