-- ============================================================
-- 回滾：migration-admin-v3-downloads-carpool-ai.sql
-- 移除新增嘅後台拼船／AI 樣本 RPC，並恢復 v2 嘅 admin_dashboard_v2()、
-- track_page_usage()、track_event() 與 merchant_ads / apple_download_days 約束
-- ============================================================

begin;

drop function if exists public.ai_fish_samples_admin_list(text, integer, integer);
drop function if exists public.admin_carpool_report_set(uuid, text, text);
drop function if exists public.admin_carpool_reports_list(text, integer);
drop function if exists public.admin_carpool_cancel(uuid, text);
drop function if exists public.admin_carpool_overview(text, integer);

-- 恢復 apple_download_days 原有 2 日約束（如存在較新 1 日資料需手動處理）
do $$
declare
  c_name text;
begin
  if to_regclass('store_sync_private.apple_download_days') is not null then
    if not exists (
      select 1 from store_sync_private.apple_download_days where processing_day < day + 2
    ) then
      for c_name in
        select conname
        from pg_constraint
        where conrelid = 'store_sync_private.apple_download_days'::regclass
          and contype = 'c'
          and pg_get_constraintdef(oid) ilike '%processing_day%'
      loop
        execute format('alter table store_sync_private.apple_download_days drop constraint if exists %I', c_name);
      end loop;
      alter table store_sync_private.apple_download_days
        add constraint apple_download_days_processing_check
        check (processing_day >= day + 2);
    end if;
  end if;
end;
$$;

-- 恢復 track_event() 原有白名單
create or replace function public.track_event(p_event text, p_src text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_src text := lower(coalesce(nullif(btrim(p_src), ''), 'direct'));
  v_day date := (now() at time zone 'Asia/Hong_Kong')::date;
begin
  if p_event is null or p_event not in ('share_open', 'share_entry', 'new_visitor') then
    return;
  end if;
  if v_src not in ('direct', 'fb', 'ig', 'yt', 'wa', 'threads', 'tg', 'x', 'other') then
    v_src := 'other';
  end if;
  insert into public.app_daily_counts (day, event, src, n)
  values (v_day, p_event, v_src, 1)
  on conflict (day, event, src) do update
    set n = public.app_daily_counts.n + 1
    where public.app_daily_counts.n < 50000;
end;
$$;

revoke all on function public.track_event(text, text) from public;
grant execute on function public.track_event(text, text) to anon, authenticated;

-- 恢復 track_page_usage()（不含 community_carpool）
create or replace function public.track_page_usage(p_entries jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  hk_day date := (now() at time zone 'Asia/Hong_Kong')::date;
  item jsonb;
  v_page text;
  v_visits integer;
  v_seconds integer;
begin
  if uid is null then
    return;
  end if;
  if jsonb_typeof(p_entries) is distinct from 'array'
     or jsonb_array_length(p_entries) = 0
     or jsonb_array_length(p_entries) > 30 then
    return;
  end if;

  for item in select value from jsonb_array_elements(p_entries) loop
    if jsonb_typeof(item) <> 'object' then
      continue;
    end if;
    v_page := nullif(trim(coalesce(item->>'page', '')), '');
    if v_page is null or v_page not in (
      'home', 'weather', 'pokedex',
      'community_feed', 'community_stories', 'leaderboard',
      'shops', 'my_catches', 'my_trips', 'my_stats', 'map',
      'quick_trip', 'record_catch', 'trips'
    ) then
      continue;
    end if;

    v_visits := least(greatest(coalesce((item->>'visits')::integer, 0), 0), 50);
    v_seconds := least(greatest(coalesce((item->>'seconds')::integer, 0), 0), 300);
    if v_visits = 0 and v_seconds = 0 then
      continue;
    end if;

    insert into public.app_page_usage (user_id, day, page_key, visits, seconds, updated_at)
    values (uid, hk_day, v_page, v_visits, v_seconds, now())
    on conflict (user_id, day, page_key) do update set
      visits     = least(public.app_page_usage.visits + excluded.visits, 5000),
      seconds    = least(public.app_page_usage.seconds + excluded.seconds, 86400),
      updated_at = now();
  end loop;

  if random() < 0.01 then
    delete from public.app_page_usage where day < (hk_day - 365);
  end if;
end;
$$;

revoke all on function public.track_page_usage(jsonb) from public, anon, authenticated;
grant execute on function public.track_page_usage(jsonb) to authenticated;

-- 恢復 migration-admin-redesign.sql 版本嘅 admin_dashboard_v2()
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
begin
  if not coalesce((select public.is_admin()), false) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  select min(day) into tracking_since from public.app_usage;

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
