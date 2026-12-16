-- Rolls back 0030 (traffic report confirmations): public.traffic_reports is 0027's view again, without
-- reporter_count, and the index 0030 added goes. Run by hand, as the database owner. Rerunnable (on a database
-- without 0030 it rebuilds the same 0027 view). Run it before any 0027 rollback.
--
-- CREATE OR REPLACE VIEW cannot drop a column, so the view is dropped and made again exactly as 0027 makes it,
-- with its options, its INSTEAD OF triggers (0027's functions, which stay), its comment and its grants, in one
-- transaction: callers never see it missing. No cascade: if anything else had come to depend on the view, the
-- drop fails and nothing changes. iOS falls back to the old column list when reporter_count is missing.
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

drop index if exists kova_private.traffic_reports_kind_recent_idx;

commit;
