-- Migration 0030: traffic report confirmations (reporter_count), for the iOS report steering contract
-- (kova-maps-ios docs/REPORT_STEERING.md, PR #95; audit finding S2, spoofed traffic reports).
--
-- public.traffic_reports (0027's owner-run, security-barrier view) gains one column, appended after the
-- existing six: reporter_count integer. For a row in the active window (created under two hours ago, at most
-- five minutes ahead, as the view already defines it) and not hidden for review, it is the number of distinct
-- non-null reporter ids with a report of the same kind within 60 metres of the row that is itself active and
-- not hidden. The row's own report is one of them, so its author is counted. It is worked out on the real
-- reporter ids in kova_private.traffic_reports, before the view masks them, so two other drivers (both shown as
-- the zero id) still count as two. One driver's several reports count once.
--   - Withdrawn reports are deleted (the view's delete trigger), so they are gone from the count.
--   - Expired reports (outside the window) are not counted, and an expired row's own reporter_count is null.
--   - Reports hidden for review (hidden_at set: three flags, waiting for an editor) are not counted, and a
--     hidden row's own reporter_count is null. Non-admins never see hidden reports, so counting them would let a
--     flagged (likely spoofed) report keep steering and would reveal that something hidden is there. A report an
--     editor restores (hidden_at cleared) counts again; one an editor removes is deleted.
--   - A null count means "no confirmation": iOS shows the report but never steers on it.
-- Distance is the haversine great-circle distance on a 6,371,008.8 m sphere (no PostGIS needed), with a
-- latitude band as a cheap prefilter; longitude is left to the haversine so the antimeridian and high latitudes
-- need no special case. The count is the same for every caller (admins too); only which rows are returned and
-- whether user_id is masked depend on the caller, exactly as in 0027.
--
-- Everything else is 0027's: same rows for each caller, same masked user_id, same ids, same INSTEAD OF insert
-- and delete triggers (CREATE OR REPLACE VIEW keeps them), same grants (re-stated below, unchanged), same view
-- options. No new identity is exposed: the only new column is an integer. What it does reveal, by design, is
-- whether nearby same-kind reports share an author (two reports 50 m apart with count 1 each came from one
-- driver), and only for reports the caller can already see.
--
-- Older apps: PostgREST's select=* now also returns reporter_count; clients that name their columns are
-- unaffected. iOS asks for reporter_count and falls back to the old column list where it is missing or refused.
-- An INSERT ... RETURNING through the view echoes whatever reporter_count the caller sent (null if none): the
-- insert trigger stores only kind and location, and the count is computed on read.
--
-- Apply after 0027 (and 0028/0029), as the database owner. Rerunnable, one transaction. A later 0027 re-run
-- keeps this view (0027 leaves a view that has reporter_count alone). Roll back with
-- supabase/rollback/0030_traffic_reporter_count_rollback.sql, which must also run before any 0027 rollback.
begin;

do $$ begin
    if to_regclass('kova_private.traffic_reports') is null
       or (select relkind from pg_class where oid = to_regclass('public.traffic_reports')) is distinct from 'v'
       or to_regprocedure('public.is_admin()') is null
       or to_regprocedure('public.traffic_reports_insert()') is null
       or to_regprocedure('public.traffic_reports_delete()') is null then
        raise exception '0030 needs 0027 first: public.traffic_reports must be 0027''s view over kova_private.traffic_reports';
    end if;
end $$;

-- The count looks up same-kind, unhidden reports in the last two hours for each row a caller reads.
create index if not exists traffic_reports_kind_recent_idx
    on kova_private.traffic_reports (kind, created_at) where hidden_at is null;

-- 0027's view, word for word, plus reporter_count at the end (CREATE OR REPLACE VIEW can only append).
create or replace view public.traffic_reports with (security_barrier = true) as
select r.id,
       case when r.user_id = (select auth.uid()) or (select public.is_admin()) then r.user_id
            else '00000000-0000-0000-0000-000000000000'::uuid end as user_id,
       r.kind, r.latitude, r.longitude, r.created_at,
       case when r.hidden_at is null
                 and r.created_at > now() - interval '2 hours' and r.created_at <= now() + interval '5 minutes'
            then (select count(distinct o.user_id)::integer
                    from kova_private.traffic_reports o
                   where o.kind = r.kind
                     and o.hidden_at is null
                     and o.created_at > now() - interval '2 hours' and o.created_at <= now() + interval '5 minutes'
                     -- 60 m is 0.00054 degrees of latitude; the band is a little wider, the haversine decides.
                     and o.latitude between r.latitude - 0.0006 and r.latitude + 0.0006
                     and 12742017.6 * asin(least(1.0, sqrt(
                             power(sin(radians(o.latitude - r.latitude) / 2), 2)
                             + cos(radians(r.latitude)) * cos(radians(o.latitude))
                               * power(sin(radians(o.longitude - r.longitude) / 2), 2)))) <= 60)
       end as reporter_count
from kova_private.traffic_reports r
where (select auth.uid()) is not null
  and ((select public.is_admin())
       or (r.hidden_at is null
           and (r.user_id = (select auth.uid())
                or (r.created_at > now() - interval '2 hours' and r.created_at <= now() + interval '5 minutes'))));
alter view public.traffic_reports set (security_invoker = false, security_barrier = true);
alter view public.traffic_reports alter column id drop default;
alter view public.traffic_reports alter column created_at drop default;
comment on view public.traffic_reports is 'Traffic reports as each caller may see them (owner-run). Base table: kova_private.traffic_reports. Writes go through INSTEAD OF triggers. reporter_count (0030): distinct reporters of the same kind within 60 m in the active two-hour window, hidden reports excluded; null for an expired or hidden row.';
comment on column public.traffic_reports.reporter_count is 'Distinct reporter ids (before masking) with an active, unhidden report of the same kind within 60 m, the row''s author included. Null when the row itself is expired or hidden.';

-- Grants exactly as 0027 left them.
revoke all on public.traffic_reports from public, anon, authenticated;
grant select, insert, delete on public.traffic_reports to authenticated;
grant select on public.traffic_reports to anon;  -- signed-out reads stay an empty list
grant all on public.traffic_reports to service_role;

-- What the apps rely on, checked before committing: the six columns in place and the count last, the view still
-- owner-run, a security barrier and masking, both write triggers, the grants, and no browser access to the base table.
do $$
declare cols text[]; opts text[];
begin
    select array_agg(attname::text || ':' || format_type(atttypid, atttypmod) order by attnum) into cols
      from pg_attribute where attrelid = 'public.traffic_reports'::regclass and attnum > 0 and not attisdropped;
    if cols is distinct from array['id:uuid', 'user_id:uuid', 'kind:text', 'latitude:double precision', 'longitude:double precision',
                                   'created_at:timestamp with time zone', 'reporter_count:integer'] then
        raise exception '0030: unexpected traffic_reports columns %', cols;
    end if;
    select reloptions into opts from pg_class where oid = 'public.traffic_reports'::regclass;
    if not ('security_barrier=true' = any (opts) and 'security_invoker=false' = any (opts)) then
        raise exception '0030: traffic_reports must stay an owner-run security barrier (options %)', opts;
    end if;
    if position('00000000-0000-0000-0000-000000000000' in pg_get_viewdef('public.traffic_reports'::regclass)) = 0 then
        raise exception '0030: traffic_reports must mask other reporters';
    end if;
    if (select count(*) from pg_trigger where tgrelid = 'public.traffic_reports'::regclass and not tgisinternal
          and tgname in ('traffic_reports_insert', 'traffic_reports_delete')) <> 2 then
        raise exception '0030: traffic_reports lost an INSTEAD OF trigger';
    end if;
    -- has_table_privilege with a list is true if ANY of them is held, so each required one is asked on its own.
    if not (has_table_privilege('authenticated', 'public.traffic_reports', 'select')
            and has_table_privilege('authenticated', 'public.traffic_reports', 'insert')
            and has_table_privilege('authenticated', 'public.traffic_reports', 'delete')
            and not has_table_privilege('authenticated', 'public.traffic_reports', 'update, truncate, references, trigger')
            and has_table_privilege('anon', 'public.traffic_reports', 'select')
            and not has_table_privilege('anon', 'public.traffic_reports', 'insert, update, delete, truncate, references, trigger')
            and has_table_privilege('service_role', 'public.traffic_reports', 'select')
            and has_table_privilege('service_role', 'public.traffic_reports', 'insert')
            and has_table_privilege('service_role', 'public.traffic_reports', 'delete')) then
        raise exception '0030: traffic_reports grants differ from 0027''s';
    end if;
    if has_table_privilege('anon', 'kova_private.traffic_reports', 'select, insert, update, delete')
       or has_table_privilege('authenticated', 'kova_private.traffic_reports', 'select, insert, update, delete') then
        raise exception '0030: browser roles can reach kova_private.traffic_reports';
    end if;
end $$;

commit;
