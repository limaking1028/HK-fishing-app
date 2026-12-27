-- ============================================================
-- 釣港後台 v3 升級：
--   1. 修復 merchant_ads 訪客 (anon) RLS 42501 權限錯誤 + 補齊 v2/v3 欄位與版位約束
--   2. app_page_usage 與 track_page_usage() 支援 'community_carpool'（拼船大廳）
--   3. track_event() 來源白名單加入 'ios_app', 'android_app', 'web'
--   4. apple_download_days 約束放寬至 processing_day >= day + 1（支援 Sales Reports 1 日延遲）
--   5. 冪等補齊 carpool_get_regions() 與 admin_set_carpool_regions()
--   6. 升級 admin_dashboard_v2()：加入 first_opens（今日即時首次開啟）、
--      apple_downloads（最新單日／近 7 日／近 14 日明細）、push_users、
--      carpool、ai_samples、carpool_reports（缺表時自動降級唔報錯）
--   7. 新增拼船管理／拼船檢舉／AI 認魚訓練樣本後台 RPC
--
-- 可重複執行（idempotent）。回滾請執行 rollback-admin-v3-downloads-carpool-ai.sql。
-- ============================================================

begin;

-- 1. 修復 merchant_ads 訪客 RLS（拆分 anon/authenticated 公開讀取與管理員讀取）+ 確保欄位與版位約束
do $$
begin
  if to_regclass('public.merchant_ads') is not null then
    alter table public.merchant_ads
      add column if not exists layout text not null default 'compact',
      add column if not exists cta_text text not null default '',
      add column if not exists admin_note text not null default '';

    if not exists (
      select 1 from pg_constraint
      where conrelid = 'public.merchant_ads'::regclass
        and conname = 'merchant_ads_layout_check'
    ) then
      alter table public.merchant_ads
        add constraint merchant_ads_layout_check
        check (layout in ('compact', 'banner'));
    end if;

    if not exists (
      select 1 from pg_constraint
      where conrelid = 'public.merchant_ads'::regclass
        and conname = 'merchant_ads_cta_text_check'
    ) then
      alter table public.merchant_ads
        add constraint merchant_ads_cta_text_check
        check (char_length(cta_text) <= 24);
    end if;

    if not exists (
      select 1 from pg_constraint
      where conrelid = 'public.merchant_ads'::regclass
        and conname = 'merchant_ads_admin_note_check'
    ) then
      alter table public.merchant_ads
        add constraint merchant_ads_admin_note_check
        check (char_length(admin_note) <= 300);
    end if;

    alter table public.merchant_ads
      drop constraint if exists merchant_ads_placement_check;

    alter table public.merchant_ads
      add constraint merchant_ads_placement_check
      check (placement in ('home', 'weather', 'merchants', 'shops', 'boats'));

    drop policy if exists "merchant_ads public active read" on public.merchant_ads;
    drop policy if exists "merchant_ads admin read" on public.merchant_ads;

    create policy "merchant_ads public active read" on public.merchant_ads
      for select to anon, authenticated
      using (
        is_active = true
        and (starts_at is null or starts_at <= now())
        and (ends_at is null or ends_at >= now())
      );

    create policy "merchant_ads admin read" on public.merchant_ads
      for select to authenticated
      using ((select public.is_admin()));
  end if;
end;
$$;

-- 2. app_page_usage 與 track_page_usage() 支援 'community_carpool'
do $$
declare
  c_name text;
begin
  if to_regclass('public.app_page_usage') is not null then
    for c_name in
      select conname
      from pg_constraint
      where conrelid = 'public.app_page_usage'::regclass
        and contype = 'c'
        and pg_get_constraintdef(oid) ilike '%page_key%'
    loop
      execute format('alter table public.app_page_usage drop constraint if exists %I', c_name);
    end loop;

    alter table public.app_page_usage
      add constraint app_page_usage_page_key_check
      check (page_key in (
        'home', 'weather', 'pokedex',
        'community_feed', 'community_carpool', 'community_stories', 'leaderboard',
        'shops', 'my_catches', 'my_trips', 'my_stats', 'map',
        'quick_trip', 'record_catch', 'trips'
      ));
  end if;
end;
$$;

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
      'community_feed', 'community_carpool', 'community_stories', 'leaderboard',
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

  -- 與 app_usage 相同：保留最近 12 個月
  if random() < 0.01 then
    delete from public.app_page_usage where day < (hk_day - 365);
  end if;
end;
$$;

revoke all on function public.track_page_usage(jsonb) from public, anon, authenticated;
grant execute on function public.track_page_usage(jsonb) to authenticated;

-- 3. 擴充 track_event() 來源白名單（加入平台來源）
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
  if v_src not in ('direct', 'fb', 'ig', 'yt', 'wa', 'threads', 'tg', 'x', 'ios_app', 'android_app', 'web', 'other') then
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

-- 4. 放寬 apple_download_days 檢查約束以支援 1 日延遲嘅 Apple Sales Reports
do $$
declare
  c_name text;
begin
  if to_regclass('store_sync_private.apple_download_days') is not null then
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
      check (processing_day >= day + 1);
  end if;
end;
$$;

-- 5. 冪等補齊拼船地區讀取與管理 RPC
do $$
begin
  if to_regclass('public.app_config') is not null then
    insert into public.app_config (key, value)
    values ('carpool_regions', '["西貢","流浮山","大埔","離島"]'::jsonb)
    on conflict (key) do nothing;

    create or replace function public.carpool_get_regions()
    returns text[]
    language sql
    stable
    security definer
    set search_path = ''
    as $fn$
      with raw_cfg as (
        select value
        from public.app_config
        where key = 'carpool_regions'
          and jsonb_typeof(value) = 'array'
      ),
      parsed as (
        select array_agg(cleaned order by ord) as regions
        from (
          select btrim(elem) as cleaned, ord
          from raw_cfg,
               jsonb_array_elements_text(raw_cfg.value) with ordinality as t(elem, ord)
          where btrim(elem) <> ''
            and btrim(elem) <> '其他'
        ) s
      )
      select case
        when coalesce(array_length((select regions from parsed), 1), 0) > 0
          then (select regions from parsed)
        else array['西貢', '流浮山', '大埔', '離島']::text[]
      end;
    $fn$;

    create or replace function public.admin_set_carpool_regions(p_regions text[])
    returns text[]
    language plpgsql
    security definer
    set search_path = ''
    as $fn$
    declare
      v_clean text[] := array[]::text[];
      v_item text;
      v_raw text;
    begin
      if not coalesce((select public.is_admin()), false) then
        raise exception 'forbidden' using errcode = '42501';
      end if;

      if p_regions is null then
        raise exception 'regions_required';
      end if;

      foreach v_raw in array p_regions loop
        v_item := left(btrim(coalesce(v_raw, '')), 20);
        if v_item <> '' and v_item <> '其他' and not (v_item = any(v_clean)) then
          v_clean := array_append(v_clean, v_item);
        end if;
      end loop;

      if coalesce(array_length(v_clean, 1), 0) < 1 then
        raise exception 'regions_empty';
      end if;

      if array_length(v_clean, 1) > 24 then
        raise exception 'regions_too_many';
      end if;

      insert into public.app_config (key, value)
      values ('carpool_regions', to_jsonb(v_clean))
      on conflict (key) do update set value = excluded.value;

      if to_regprocedure('public.admin_log(text, text, text, jsonb)') is not null then
        perform public.admin_log(
          'carpool_regions_update',
          'config',
          'carpool_regions',
          jsonb_build_object('regions', v_clean)
        );
      end if;

      return v_clean;
    end;
    $fn$;

    revoke all on function public.carpool_get_regions() from public;
    grant execute on function public.carpool_get_regions() to anon, authenticated;

    revoke all on function public.admin_set_carpool_regions(text[]) from public, anon;
    grant execute on function public.admin_set_carpool_regions(text[]) to authenticated;
  end if;
end;
$$;

-- 6. 升級 admin_dashboard_v2()：保留所有舊欄位並加入即時首次開啟、單日下載、推送人數、拼船與 AI 認魚摘要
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
    execute $q$
      select count(distinct dt.user_id)::bigint
      from public.device_tokens dt
      where not exists (select 1 from public.founders_excluded x where x.user_id = dt.user_id)
    $q$ into v_push_users;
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

-- 7. 後台新增 RPC：拼船管理、拼船檢舉、AI 認魚訓練樣本
create or replace function public.admin_carpool_overview(
  p_status text default null,
  p_limit integer default 50
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_status text := nullif(btrim(coalesce(p_status, '')), '');
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 200);
  v_result jsonb;
begin
  if not coalesce((select public.is_admin()), false) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  if to_regclass('public.boat_carpools') is null then
    return jsonb_build_object('enabled', false);
  end if;

  if v_status not in ('open', 'full', 'cancelled') then
    v_status := null;
  end if;

  execute $q$
    with counts as (
      select
        count(*) filter (where status = 'open')::int as open_cnt,
        count(*) filter (where status = 'full')::int as full_cnt,
        count(*) filter (where status = 'cancelled')::int as cancelled_cnt,
        count(*) filter (where kind = 'boat_direct')::int as boat_direct_cnt,
        count(*) filter (where kind <> 'boat_direct')::int as angler_share_cnt
      from public.boat_carpools
      where deleted_at is null
    ),
    b_counts as (
      select
        coalesce(sum(seats) filter (where status = 'confirmed'), 0)::int as bookings_confirmed,
        coalesce(count(*) filter (where status = 'pending'), 0)::int as bookings_pending
      from public.boat_carpool_bookings
    ),
    trip_rows as (
      select
        bc.id,
        bc.kind,
        bc.booking_mode,
        bc.trip_date,
        bc.time_range,
        bc.departure_at,
        bc.region,
        bc.pier,
        bc.method,
        bc.price_per_person,
        bc.price_note,
        bc.total_seats,
        bc.external_booked_seats,
        coalesce((
          select sum(b.seats)::int
          from public.boat_carpool_bookings b
          where b.carpool_id = bc.id and b.status = 'confirmed'
        ), 0) as confirmed_seats,
        coalesce((
          select count(*)::int
          from public.boat_carpool_bookings b
          where b.carpool_id = bc.id and b.status = 'pending'
        ), 0) as pending_seats,
        bc.status,
        bc.cancel_reason,
        bc.created_at,
        bc.host_id,
        u.display_name as host_name,
        m.name as boat_name
      from public.boat_carpools bc
      left join public.users u on u.id = bc.host_id
      left join public.merchants m on m.id = bc.merchant_id
      where bc.deleted_at is null
        and ($1 is null or bc.status = $1)
      order by bc.created_at desc
      limit $2
    )
    select jsonb_build_object(
      'enabled', true,
      'counts', jsonb_build_object(
        'open', (select open_cnt from counts),
        'full', (select full_cnt from counts),
        'cancelled', (select cancelled_cnt from counts),
        'boat_direct', (select boat_direct_cnt from counts),
        'angler_share', (select angler_share_cnt from counts),
        'bookings_confirmed', (select bookings_confirmed from b_counts),
        'bookings_pending', (select bookings_pending from b_counts)
      ),
      'trips', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', r.id,
          'kind', r.kind,
          'booking_mode', r.booking_mode,
          'trip_date', r.trip_date,
          'time_range', r.time_range,
          'departure_at', r.departure_at,
          'region', r.region,
          'pier', r.pier,
          'method', r.method,
          'price_per_person', r.price_per_person,
          'price_note', r.price_note,
          'total_seats', r.total_seats,
          'external_booked_seats', r.external_booked_seats,
          'confirmed_seats', r.confirmed_seats,
          'pending_seats', r.pending_seats,
          'status', r.status,
          'cancel_reason', r.cancel_reason,
          'created_at', r.created_at,
          'host_id', r.host_id,
          'host_name', r.host_name,
          'boat_name', r.boat_name
        ) order by r.created_at desc)
        from trip_rows r
      ), '[]'::jsonb)
    )
  $q$ into v_result using v_status, v_limit;

  return v_result;
end;
$$;

revoke all on function public.admin_carpool_overview(text, integer) from public, anon, authenticated;
grant execute on function public.admin_carpool_overview(text, integer) to authenticated;

create or replace function public.admin_carpool_cancel(
  p_id uuid,
  p_reason text default null
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_reason text := left(coalesce(nullif(btrim(p_reason), ''), '管理員下架'), 120);
  v_updated boolean := false;
begin
  if not coalesce((select public.is_admin()), false) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  if to_regclass('public.boat_carpools') is null then
    return false;
  end if;

  execute $q$
    update public.boat_carpools
    set status = 'cancelled',
        cancel_reason = $2,
        updated_at = now()
    where id = $1
      and deleted_at is null
  $q$ using p_id, v_reason;

  v_updated := found;

  if v_updated and to_regprocedure('public.admin_log(text, text, text, jsonb)') is not null then
    perform public.admin_log(
      'carpool_cancel',
      'carpool',
      p_id::text,
      jsonb_build_object('reason', v_reason)
    );
  end if;

  return v_updated;
end;
$$;

revoke all on function public.admin_carpool_cancel(uuid, text) from public, anon, authenticated;
grant execute on function public.admin_carpool_cancel(uuid, text) to authenticated;

create or replace function public.admin_carpool_reports_list(
  p_status text default 'open',
  p_limit integer default 100
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_status text := nullif(btrim(coalesce(p_status, '')), '');
  v_limit integer := least(greatest(coalesce(p_limit, 100), 1), 300);
  v_rows jsonb;
begin
  if not coalesce((select public.is_admin()), false) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  if to_regclass('public.boat_carpool_reports') is null or to_regclass('public.boat_carpools') is null then
    return '[]'::jsonb;
  end if;

  if v_status not in ('open', 'resolved', 'dismissed') then
    v_status := null;
  end if;

  execute $q$
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', r.id,
      'carpool_id', r.carpool_id,
      'reason', r.reason,
      'detail', r.detail,
      'status', r.status,
      'admin_note', r.admin_note,
      'handled_at', r.handled_at,
      'created_at', r.created_at,
      'trip_date', bc.trip_date,
      'region', bc.region,
      'pier', bc.pier,
      'kind', bc.kind,
      'carpool_status', bc.status,
      'host_id', bc.host_id,
      'host_name', hu.display_name,
      'reporter_name', ru.display_name
    ) order by r.created_at desc), '[]'::jsonb)
    from (
      select *
      from public.boat_carpool_reports
      where ($1 is null or status = $1)
      order by created_at desc
      limit $2
    ) r
    left join public.boat_carpools bc on bc.id = r.carpool_id
    left join public.users hu on hu.id = bc.host_id
    left join public.users ru on ru.id = r.reporter_id
  $q$ into v_rows using v_status, v_limit;

  return coalesce(v_rows, '[]'::jsonb);
end;
$$;

revoke all on function public.admin_carpool_reports_list(text, integer) from public, anon, authenticated;
grant execute on function public.admin_carpool_reports_list(text, integer) to authenticated;

create or replace function public.admin_carpool_report_set(
  p_id uuid,
  p_status text,
  p_note text default null
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_note text := left(coalesce(btrim(p_note), ''), 200);
begin
  if not coalesce((select public.is_admin()), false) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  if p_status not in ('open', 'resolved', 'dismissed') then
    raise exception 'invalid status';
  end if;

  if to_regclass('public.boat_carpool_reports') is null then
    return false;
  end if;

  execute $q$
    update public.boat_carpool_reports
    set status = $2,
        admin_note = $3,
        handled_at = case when $2 = 'open' then null else now() end
    where id = $1
  $q$ using p_id, p_status, v_note;

  return found;
end;
$$;

revoke all on function public.admin_carpool_report_set(uuid, text, text) from public, anon, authenticated;
grant execute on function public.admin_carpool_report_set(uuid, text, text) to authenticated;

create or replace function public.ai_fish_samples_admin_list(
  p_species text default null,
  p_limit integer default 60,
  p_offset integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_species text := nullif(btrim(coalesce(p_species, '')), '');
  v_limit integer := least(greatest(coalesce(p_limit, 60), 1), 200);
  v_offset integer := greatest(coalesce(p_offset, 0), 0);
  v_today date := (now() at time zone 'Asia/Hong_Kong')::date;
  v_result jsonb;
begin
  if not coalesce((select public.is_admin()), false) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  if to_regclass('public.ai_fish_samples') is null then
    return jsonb_build_object('enabled', false);
  end if;

  execute $q$
    select jsonb_build_object(
      'enabled', true,
      'total', (select count(*)::int from public.ai_fish_samples where status <> 'rejected'),
      'goal', 3000,
      'today', (select count(*)::int from public.ai_fish_samples where status <> 'rejected' and (created_at at time zone 'Asia/Hong_Kong')::date = $1),
      'contributors', (select count(distinct user_id)::int from public.ai_fish_samples where status <> 'rejected'),
      'species_counts', coalesce((
        select jsonb_agg(jsonb_build_object('species', s.species, 'count', s.cnt) order by s.cnt desc, s.species asc)
        from (
          select species, count(*)::int as cnt
          from public.ai_fish_samples
          where status <> 'rejected'
          group by species
        ) s
      ), '[]'::jsonb),
      'items', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', i.id,
          'species', i.species,
          'storage_path', i.storage_path,
          'status', i.status,
          'created_at', i.created_at,
          'user_id', i.user_id,
          'display_name', i.display_name
        ) order by i.created_at desc)
        from (
          select a.id, a.species, a.storage_path, a.status, a.created_at, a.user_id, u.display_name
          from public.ai_fish_samples a
          left join public.users u on u.id = a.user_id
          where a.status <> 'rejected'
            and ($2 is null or a.species = $2)
          order by a.created_at desc
          limit $3 offset $4
        ) i
      ), '[]'::jsonb)
    )
  $q$ into v_result using v_today, v_species, v_limit, v_offset;

  return v_result;
end;
$$;

revoke all on function public.ai_fish_samples_admin_list(text, integer, integer) from public, anon, authenticated;
grant execute on function public.ai_fish_samples_admin_list(text, integer, integer) to authenticated;

do $$
begin
  if to_regclass('public.ai_fish_samples') is not null then
    create or replace function public.ai_fish_samples_admin_delete(p_id uuid)
    returns boolean
    language plpgsql
    security definer
    set search_path = ''
    as $fn$
    begin
      if not coalesce((select public.is_admin()), false) then
        raise exception 'FORBIDDEN' using errcode = '42501';
      end if;
      update public.ai_fish_samples set status = 'rejected' where id = p_id;
      return found;
    end;
    $fn$;

    revoke all on function public.ai_fish_samples_admin_delete(uuid) from public, anon, authenticated;
    grant execute on function public.ai_fish_samples_admin_delete(uuid) to authenticated;
  end if;
end;
$$;

drop policy if exists "ai_fish_samples_read_admin" on storage.objects;
create policy "ai_fish_samples_read_admin"
  on storage.objects for select to authenticated
  using (
    bucket_id = 'ai-fish-samples'
    and coalesce((select public.is_admin()), false)
  );

notify pgrst, 'reload schema';

commit;
