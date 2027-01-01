-- =====================================================================
-- migration-v236-admin-push-rate.sql
-- 更新 admin_dashboard_v2()：
--   push_users 只計算有效開啟推送嘅用戶（device_tokens.enabled = true
--   且 notification_prefs.enabled = true），排除已停用／失效裝置 token。
-- 冪等，可安全重複執行。
-- =====================================================================

begin;

create or replace function public.admin_dashboard_v2()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  today date := (now() at time zone 'Asia/Hong_Kong')::date;
  start_today timestamptz := today::timestamp at time zone 'Asia/Hong_Kong';
  start_7d timestamptz := (today - 6)::timestamp at time zone 'Asia/Hong_Kong';
  tracking_since date;
  v_carpool_reports integer := 0;
  v_first_opens jsonb := null;
  v_apple_downloads jsonb := null;
  v_push_users bigint := null;
  v_carpool jsonb := null;
  v_ai_samples jsonb := null;
begin
  if not coalesce((select public.is_admin()), false) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  select min(day) into tracking_since from public.app_usage;

  if to_regclass('public.boat_carpool_reports') is not null then
    execute $q$
      select count(*)::int from public.boat_carpool_reports where status = 'open'
    $q$ into v_carpool_reports;
  end if;

  if to_regclass('public.app_daily_counts') is not null then
    execute $q$
      select jsonb_build_object(
        'today', coalesce((select sum(n)::int from public.app_daily_counts where event = 'new_visitor' and day = $1), 0),
        'yesterday', coalesce((select sum(n)::int from public.app_daily_counts where event = 'new_visitor' and day = ($1 - 1)), 0),
        'last_7d', coalesce((select sum(n)::int from public.app_daily_counts where event = 'new_visitor' and day between ($1 - 6) and $1), 0),
        'today_by_src', coalesce((select jsonb_object_agg(src, n) from (
          select src, sum(n)::int as n
          from public.app_daily_counts
          where event = 'new_visitor' and day = $1
          group by src
        ) s), '{}'::jsonb)
      )
    $q$ into v_first_opens using today;
  end if;

  if to_regclass('store_sync_private.apple_download_days') is not null then
    execute $q$
      with recent as (
        select day, first_time_total::bigint as cnt
        from store_sync_private.apple_download_days
        order by day desc
        limit 14
      ),
      latest as (
        select day, cnt from recent order by day desc limit 1
      ),
      prev as (
        select day, cnt from recent order by day desc offset 1 limit 1
      )
      select case
        when exists (select 1 from latest) then jsonb_build_object(
          'latest_day', (select day from latest),
          'latest_count', (select cnt from latest),
          'prev_day', (select day from prev),
          'prev_count', (select cnt from prev),
          'last_7d', coalesce((
            select sum(a.first_time_total)::bigint
            from store_sync_private.apple_download_days a
            where a.day between ((select day from latest) - 6) and (select day from latest)
          ), 0),
          'recent_days', coalesce((
            select jsonb_agg(jsonb_build_object('day', r.day, 'count', r.cnt) order by r.day desc)
            from recent r
          ), '[]'::jsonb)
        )
        else null
      end
    $q$ into v_apple_downloads;
  end if;

  if to_regclass('public.device_tokens') is not null then
    if to_regclass('public.notification_prefs') is not null then
      execute $q$
        select count(distinct dt.user_id)::bigint
        from public.device_tokens dt
        join public.notification_prefs np on np.user_id = dt.user_id and np.enabled = true
        where dt.enabled = true
          and not exists (select 1 from public.founders_excluded x where x.user_id = dt.user_id)
      $q$ into v_push_users;
    else
      execute $q$
        select count(distinct dt.user_id)::bigint
        from public.device_tokens dt
        where dt.enabled = true
          and not exists (select 1 from public.founders_excluded x where x.user_id = dt.user_id)
      $q$ into v_push_users;
    end if;
  end if;

  if to_regclass('public.boat_carpools') is not null then
    execute $q$
      select jsonb_build_object(
        'open', (select count(*)::int from public.boat_carpools where deleted_at is null and status = 'open'),
        'full', (select count(*)::int from public.boat_carpools where deleted_at is null and status = 'full'),
        'upcoming', (select count(*)::int from public.boat_carpools where deleted_at is null and status in ('open', 'full') and departure_at >= now()),
        'bookings_confirmed', case when to_regclass('public.boat_carpool_bookings') is not null
          then (select count(*)::int from public.boat_carpool_bookings where status = 'confirmed') else 0 end,
        'bookings_pending', case when to_regclass('public.boat_carpool_bookings') is not null
          then (select count(*)::int from public.boat_carpool_bookings where status = 'pending') else 0 end
      )
    $q$ into v_carpool;
  end if;

  if to_regclass('public.ai_fish_samples') is not null then
    execute $q$
      select jsonb_build_object(
        'total', (select count(*)::int from public.ai_fish_samples where status <> 'rejected'),
        'goal', 3000,
        'today', (select count(*)::int from public.ai_fish_samples where status <> 'rejected' and (created_at at time zone 'Asia/Hong_Kong')::date = $1),
        'contributors', (select count(distinct user_id)::int from public.ai_fish_samples where status <> 'rejected'),
        'species_covered', (select count(distinct species)::int from public.ai_fish_samples where status <> 'rejected')
      )
    $q$ into v_ai_samples using today;
  end if;

  return jsonb_build_object(
    'day', today,
    'as_of', now(),
    'online_window_minutes', 5,
    'online', (
      select count(distinct active_uid)
      from (
        select u.user_id as active_uid
        from public.app_usage u
        join auth.users a on a.id = u.user_id
        where u.last_report_at >= now() - interval '5 minutes'
          and not exists (select 1 from public.founders_excluded x where x.user_id = u.user_id)
        union
        select p.user_id as active_uid
        from public.app_page_usage p
        join auth.users a on a.id = p.user_id
        where p.updated_at >= now() - interval '5 minutes'
          and not exists (select 1 from public.founders_excluded x where x.user_id = p.user_id)
      ) online_users
    ),
    'daily', (
      select jsonb_agg(jsonb_build_object(
        'd', d.day,
        'u', case when d.day >= tracking_since then coalesce(a.n, 0) end,
        'minutes_total', case when d.day >= tracking_since then round(coalesce(a.seconds, 0) / 60.0, 1) end,
        'minutes_average', round(a.seconds / 60.0 / nullif(a.n, 0), 1)
      ) order by d.day)
      from (select today - i as day from generate_series(0, 29) i) d
      left join (
        select u.day, count(distinct u.user_id) n, sum(u.seconds) seconds
        from public.app_usage u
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
    'carpool_reports', v_carpool_reports,
    'posts', (select count(*) from public.community_posts where deleted_at is null and created_at >= start_today),
    'users_total', (
      select count(*) from auth.users a
      where not exists (select 1 from public.founders_excluded x where x.user_id = a.id)
    ),
    'registrations', (
      select count(*) from auth.users a
      where a.created_at >= start_today
        and not exists (select 1 from public.founders_excluded x where x.user_id = a.id)
    ),
    'registrations_7d', (
      select count(*) from auth.users a
      where a.created_at >= start_7d
        and not exists (select 1 from public.founders_excluded x where x.user_id = a.id)
    ),
    'first_opens', v_first_opens,
    'apple_downloads', v_apple_downloads,
    'push_users', v_push_users,
    'carpool', v_carpool,
    'ai_samples', v_ai_samples,
    'stores', (
      select coalesce(jsonb_object_agg(platform,
        jsonb_build_object('total', first_time_total, 'day', through_day)), '{}'::jsonb)
      from public.admin_store_download_totals
    ),
    'backups', (
      select coalesce(jsonb_object_agg(job_name, jsonb_build_object(
        'status', status,
        'ran_at', ran_at,
        'duration_sec', duration_sec,
        'summary', summary,
        'run_url', run_url
      )), '{}'::jsonb)
      from (
        select distinct on (job_name)
          job_name, status, ran_at, duration_sec, summary, run_url
        from public.admin_backup_runs
        order by job_name, ran_at desc, id desc
      ) latest
    ),
    'gmail', (
      select jsonb_build_object(
        'unread_count', g.unread_count,
        'latest_messages', g.latest_messages,
        'checked_at', g.checked_at
      )
      from public.admin_gmail_status g
      where g.singleton
    )
  );
end;
$$;

revoke all on function public.admin_dashboard_v2() from public, anon, authenticated;
grant execute on function public.admin_dashboard_v2() to authenticated;

notify pgrst, 'reload schema';

commit;
