-- ============================================================
-- 回滾：migration-admin-redesign.sql
-- 恢復原有 admin_dashboard_v2() 定義並移除新增嘅頁面分析、備份同步與 Gmail 同步物件
-- ============================================================

begin;

drop function if exists public.admin_ops_history(integer);
drop function if exists public.admin_page_analytics(integer);
drop function if exists public.sync_gmail_status(text, integer, jsonb, timestamptz);
drop function if exists public.report_backup_status(text, text, text, timestamptz, integer, text, text);
drop function if exists public.track_page_usage(jsonb);

drop table if exists public.admin_gmail_status;
drop table if exists public.admin_backup_runs;
drop table if exists public.app_page_usage;
drop table if exists ops_sync_private.sync_tokens;
drop schema if exists ops_sync_private;

-- 恢復 migration-admin-dashboard-usage-metrics.sql 版本嘅 admin_dashboard_v2()
create or replace function public.admin_dashboard_v2()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  today date := (now() at time zone 'Asia/Hong_Kong')::date;
  start_today timestamptz := today::timestamp at time zone 'Asia/Hong_Kong';
  tracking_since date;
begin
  if not coalesce((select public.is_admin()), false) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  select min(day) into tracking_since from public.app_usage;
  return jsonb_build_object(
    'day', today,
    'as_of', now(),
    'online', (select count(distinct u.user_id) from public.app_usage u
      join auth.users a on a.id = u.user_id
      where u.last_report_at >= now() - interval '2 minutes'
        and not exists (select 1 from public.founders_excluded x where x.user_id = u.user_id)),
    'daily', (
      select jsonb_agg(jsonb_build_object('d', d.day, 'u',
        case when d.day >= tracking_since then coalesce(a.n, 0) end,
        'minutes_total', case when d.day >= tracking_since then round(coalesce(a.seconds, 0) / 60.0, 1) end,
        'minutes_average', round(a.seconds / 60.0 / nullif(a.n, 0), 1)
      ) order by d.day)
      from (select today - i as day from generate_series(0, 29) i) d
      left join (
        select u.day, count(distinct u.user_id) n, sum(u.seconds) seconds from public.app_usage u
        join auth.users a on a.id = u.user_id
        where u.day between today - 29 and today
          and not exists (select 1 from public.founders_excluded x where x.user_id = u.user_id)
        group by u.day
      ) a on a.day = d.day
    ),
    'reviews', jsonb_build_object(
      'weight', (select count(*) from public.lb_pending_ids()),
      'species', (select count(*) from public.lb_species_pending()),
      'bulk', (select count(*) from public.lb_review_queue)
    ),
    'feedback', (select count(*) from public.feedback where status = 'new'),
    'reports', (select count(*) from public.content_reports where status = 'open'),
    'community_reports', (select count(*) from public.community_reports where status = 'open'),
    'posts', (select count(*) from public.community_posts where deleted_at is null and created_at >= start_today),
    'users_total', (select count(*) from auth.users a
      where not exists (select 1 from public.founders_excluded x where x.user_id = a.id)),
    'registrations', (select count(*) from auth.users a where a.created_at >= start_today
      and not exists (select 1 from public.founders_excluded x where x.user_id = a.id)),
    'stores', (select coalesce(jsonb_object_agg(platform,
      jsonb_build_object('total', first_time_total, 'day', through_day)), '{}'::jsonb)
      from public.admin_store_download_totals)
  );
end;
$$;

revoke all on function public.admin_dashboard_v2() from public, anon, authenticated;
grant execute on function public.admin_dashboard_v2() to authenticated;

commit;
