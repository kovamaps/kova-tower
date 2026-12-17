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
--   - Reports by accounts in public.blocked_reporters (blocked in Moderation) confirm nobody else's: an editor who
--     blocks a spoofer stops them confirming other reports at once, and their own reports (still visible until they
--     expire or are removed, as before) count their author and need a real second reporter to reach 2. A blocked
--     author still counts on their own row, so the count never reveals that an author is blocked (it is never 0).
--   - A null count means "no confirmation": iOS shows the report but never steers on it.
-- Distance is the haversine great-circle distance on a 6,371,008.8 m sphere (no PostGIS needed). Candidates are
-- found through traffic_reports_kind_cell_idx: same kind, latitude in the row's 0.001-degree cell (111 m) or
-- either neighbour (60 m is 0.00054 degrees, so no closer report is ever two cells away), then the window. The
-- cells are an equality lookup, so the planner picks this index over the apps' (created_at, latitude, longitude)
-- area index (measured: 3,000 rows read in a dense 20 km box over 600,000 reports, about 40 ms; a range on
-- latitude was mis-estimated and took seconds). Each row's count is its own lookup, so reading a cluster of n
-- same-kind reports in one cell costs about n^2: 1,000 in a cell read in 0.35 s, 5,000 in 14 s (past Supabase's
-- 8 s statement timeout). Packing that many takes hundreds of day-old accounts at 10 reports an hour each; if it
-- ever matters, cap the candidates per row (the rate limit means 200 rows hold at least 10 distinct reporters). Longitude is left to the haversine, so the antimeridian and high
-- latitudes need no special case. The count is the same for every caller (admins too); only which rows are
-- returned and whether user_id is masked depend on the caller, exactly as in 0027.
--
-- Everything else is 0027's: same rows for each caller, same masked user_id, same ids, same INSTEAD OF insert
-- and delete triggers (CREATE OR REPLACE VIEW keeps them), same grants (re-stated below, unchanged), same view
-- options. No new identity is exposed: the only new column is an integer. What it does reveal, by design, is
-- whether nearby same-kind reports share an author (two reports 50 m apart with count 1 each came from one
-- driver), and only for reports the caller can already see.
--
-- Filing: 0027's insert trigger is unchanged and still does all the checking and the insert. A second INSTEAD OF
-- trigger, traffic_reports_insert_count (it fires after it, by name), only reads the new row's reporter_count back
-- through this view, so INSERT ... RETURNING gives the filer their report's real count (their own report counts),
-- never a value the client sent.
--
-- Clients: iOS asks for reporter_count and falls back to the old column list where it is missing or refused.
-- Android and the web name their six columns (Android also ignores unknown keys); Tower reads select=* and
-- ignores the extra column.
--
-- Apply after 0027 (and 0028/0029), as the database owner. Rerunnable, one transaction. The new index is built
-- inside the transaction, blocking report inserts while it builds (well under a second at today's size). A later
-- 0027 re-run rebuilds 0027's view without the count (it warns): re-run 0030 straight after it. Roll back with
-- supabase/rollback/0030_traffic_reporter_count_rollback.sql, which must also run before any 0027 rollback.
begin;

do $$ begin
    if to_regclass('kova_private.traffic_reports') is null
       or (select relkind from pg_class where oid = to_regclass('public.traffic_reports')) is distinct from 'v'
       or to_regclass('public.blocked_reporters') is null
       or to_regprocedure('public.is_admin()') is null
       or to_regprocedure('public.traffic_reports_insert()') is null
       or to_regprocedure('public.traffic_reports_delete()') is null then
        raise exception '0030 needs 0027 first: public.traffic_reports must be 0027''s view over kova_private.traffic_reports';
    end if;
end $$;

-- Same kind, latitude cell, then time: what the count looks up for each row a caller reads. (An earlier
-- revision of this branch built (kind, created_at), which the planner never used; dropped if present.)
drop index if exists kova_private.traffic_reports_kind_recent_idx;
create index if not exists traffic_reports_kind_cell_idx
    on kova_private.traffic_reports (kind, (floor(latitude * 1000)), created_at) where hidden_at is null;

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
                     and floor(o.latitude * 1000) = any (array[floor(r.latitude * 1000) - 1, floor(r.latitude * 1000), floor(r.latitude * 1000) + 1])
                     and o.created_at > now() - interval '2 hours' and o.created_at <= now() + interval '5 minutes'
                     and 12742017.6 * asin(least(1.0, sqrt(
                             power(sin(radians(o.latitude - r.latitude) / 2), 2)
                             + cos(radians(r.latitude)) * cos(radians(o.latitude))
                               * power(sin(radians(o.longitude - r.longitude) / 2), 2)))) <= 60
                     and (o.user_id = r.user_id or not exists (select 1 from public.blocked_reporters b where b.user_id = o.user_id)))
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
comment on view public.traffic_reports is 'Traffic reports as each caller may see them (owner-run). Base table: kova_private.traffic_reports. Writes go through INSTEAD OF triggers. reporter_count (0030): distinct reporters of the same kind within 60 m in the active two-hour window, hidden reports and blocked reporters excluded; null for an expired or hidden row.';
comment on column public.traffic_reports.reporter_count is 'Distinct reporter ids (before masking) with an active, unhidden report of the same kind within 60 m, the row''s author included; other blocked reporters left out. Null when the row itself is expired or hidden.';

-- After 0027's insert trigger has filed the report (and set new.id), read its count back through this view as the
-- filer (invoker rights: the filer may read their own report), so RETURNING carries the real value.
create or replace function kova_private.traffic_reports_insert_count()
returns trigger language plpgsql set search_path = ''
as $$ begin
    new.reporter_count := (select v.reporter_count from public.traffic_reports v where v.id = new.id);
    return new;
end $$;
revoke all on function kova_private.traffic_reports_insert_count() from public, anon, authenticated;
drop trigger if exists traffic_reports_insert_count on public.traffic_reports;
create trigger traffic_reports_insert_count instead of insert on public.traffic_reports
    for each row execute function kova_private.traffic_reports_insert_count();

-- Grants exactly as 0027 left them.
revoke all on public.traffic_reports from public, anon, authenticated;
grant select, insert, delete on public.traffic_reports to authenticated;
grant select on public.traffic_reports to anon;  -- signed-out reads stay an empty list
grant all on public.traffic_reports to service_role;

-- What the apps rely on, checked before committing: the six columns in place and the count last, the view still
-- owner-run (by a role that can read the base table), a security barrier and masking, its write triggers, the
-- grants, and no browser access to the base table.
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
    if not (has_table_privilege((select relowner from pg_class where oid = 'public.traffic_reports'::regclass), 'kova_private.traffic_reports', 'select')
            and has_table_privilege((select relowner from pg_class where oid = 'public.traffic_reports'::regclass), 'public.blocked_reporters', 'select')) then
        raise exception '0030: the view''s owner cannot read kova_private.traffic_reports and public.blocked_reporters';
    end if;
    if position('00000000-0000-0000-0000-000000000000' in pg_get_viewdef('public.traffic_reports'::regclass)) = 0 then
        raise exception '0030: traffic_reports must mask other reporters';
    end if;
    if (select array_agg(tgname::text order by tgname) from pg_trigger where tgrelid = 'public.traffic_reports'::regclass and not tgisinternal)
       is distinct from array['traffic_reports_delete', 'traffic_reports_insert', 'traffic_reports_insert_count'] then
        raise exception '0030: traffic_reports triggers are not 0027''s two plus the count read-back';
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
            and has_table_privilege('service_role', 'public.traffic_reports', 'delete')
            and not exists (select 1 from pg_class c, aclexplode(c.relacl) a where c.oid = 'public.traffic_reports'::regclass and a.grantee = 0)) then
        raise exception '0030: traffic_reports grants differ from 0027''s';
    end if;
    if has_table_privilege('anon', 'kova_private.traffic_reports', 'select, insert, update, delete')
       or has_table_privilege('authenticated', 'kova_private.traffic_reports', 'select, insert, update, delete') then
        raise exception '0030: browser roles can reach kova_private.traffic_reports';
    end if;
end $$;

commit;
