-- ============================================================
-- 釣港後台重整：頁面進入次數／停留時間 + 備份狀態回報 + Gmail 狀態同步
--
-- 新增：
--   1. public.app_page_usage：每位用戶、每日、每頁／功能進入次數與停留秒數
--   2. public.track_page_usage(jsonb)：App 批量上報頁面進入次數與停留秒數
--   3. public.admin_page_analytics(integer)：後台查詢各頁進入次數與停留時間（1/7/30 日）
--   4. ops_sync_private.sync_tokens：獨立加密 Token Hash（不暴露 service_role）
--   5. public.admin_backup_runs + public.report_backup_status(...)：GitHub Actions 備份狀態回報
--   6. public.admin_gmail_status + public.sync_gmail_status(...)：Google Apps Script 同步 Gmail 未讀數與主旨
--   7. public.admin_ops_history(integer)：後台查詢備份歷史與 Gmail 狀態
--   8. 更新 public.admin_dashboard_v2()：在線窗口改為 5 分鐘，並附帶近 7 日註冊、最新備份與 Gmail 狀態
--
-- 可重複執行（idempotent）。回滾請執行 rollback-admin-redesign.sql。
-- ============================================================

begin;

-- 1. 頁面／功能使用統計表（刪除帳戶時經 FK CASCADE 自動清理）
create table if not exists public.app_page_usage (
  user_id    uuid not null references auth.users(id) on delete cascade,
  day        date not null,
  page_key   text not null check (page_key in (
    'home', 'weather', 'pokedex',
    'community_feed', 'community_stories', 'leaderboard',
    'shops', 'my_catches', 'my_trips', 'my_stats', 'map',
    'quick_trip', 'record_catch', 'trips'
  )),
  visits     integer not null default 0 check (visits >= 0),
  seconds    integer not null default 0 check (seconds >= 0),
  updated_at timestamptz not null default now(),
  primary key (user_id, day, page_key)
);

alter table public.app_page_usage enable row level security;
revoke all on public.app_page_usage from public, anon, authenticated;

create index if not exists app_page_usage_day_page_idx
  on public.app_page_usage (day, page_key);
create index if not exists app_page_usage_updated_at_idx
  on public.app_page_usage (updated_at desc);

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

  -- 與 app_usage 相同：保留最近 12 個月
  if random() < 0.01 then
    delete from public.app_page_usage where day < (hk_day - 365);
  end if;
end;
$$;

revoke all on function public.track_page_usage(jsonb) from public, anon, authenticated;
grant execute on function public.track_page_usage(jsonb) to authenticated;

-- 2. 運維同步專用私有 Schema（沿用 store_sync_private Token Hash 驗證模式）
create schema if not exists ops_sync_private;
revoke all on schema ops_sync_private from public, anon, authenticated;

create table if not exists ops_sync_private.sync_tokens (
  source     text primary key check (source in ('backup', 'gmail')),
  token_hash bytea not null check (octet_length(token_hash) = 32),
  updated_at timestamptz not null default now()
);
alter table ops_sync_private.sync_tokens enable row level security;
revoke all on ops_sync_private.sync_tokens from public, anon, authenticated;

-- 3. Google Drive 備份執行紀錄表
create table if not exists public.admin_backup_runs (
  id           bigserial primary key,
  job_name     text not null check (job_name in ('db-daily', 'photos-weekly', 'restore-test-monthly')),
  status       text not null check (status in ('success', 'failure')),
  ran_at       timestamptz not null default now(),
  duration_sec integer check (duration_sec is null or duration_sec >= 0),
  summary      text,
  run_url      text,
  created_at   timestamptz not null default now()
);
alter table public.admin_backup_runs enable row level security;
revoke all on public.admin_backup_runs from public, anon, authenticated;
grant select, insert on public.admin_backup_runs to service_role;

create index if not exists admin_backup_runs_job_ran_idx
  on public.admin_backup_runs (job_name, ran_at desc);

-- 4. 釣港 Gmail 未讀狀態表（單一快照）
create table if not exists public.admin_gmail_status (
  singleton       boolean primary key default true check (singleton),
  unread_count    integer not null default 0 check (unread_count >= 0),
  latest_messages jsonb not null default '[]'::jsonb,
  checked_at      timestamptz not null default now()
);
alter table public.admin_gmail_status enable row level security;
revoke all on public.admin_gmail_status from public, anon, authenticated;
grant select, insert, update on public.admin_gmail_status to service_role;

-- 5. GitHub Actions 備份狀態回報 RPC（只接受 64 字元專用 Token）
create or replace function public.report_backup_status(
  p_token        text,
  p_job_name     text,
  p_status       text,
  p_ran_at       timestamptz default now(),
  p_duration_sec integer default null,
  p_summary      text default null,
  p_run_url      text default null
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  supplied_hash bytea;
  v_url text;
  v_summary text;
begin
  if coalesce(octet_length(p_token), 0) <> 64 then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  supplied_hash := sha256(convert_to(p_token, 'UTF8'));
  if not exists (
    select 1 from ops_sync_private.sync_tokens t
    where t.source = 'backup' and t.token_hash = supplied_hash
  ) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  if p_job_name not in ('db-daily', 'photos-weekly', 'restore-test-monthly') then
    raise exception 'invalid job_name';
  end if;
  if p_status not in ('success', 'failure') then
    raise exception 'invalid status';
  end if;

  v_summary := nullif(left(trim(coalesce(p_summary, '')), 300), '');
  v_url := nullif(left(trim(coalesce(p_run_url, '')), 300), '');
  if v_url is not null and v_url !~ '^https://github\.com/' then
    v_url := null;
  end if;

  insert into public.admin_backup_runs (job_name, status, ran_at, duration_sec, summary, run_url)
  values (
    p_job_name,
    p_status,
    coalesce(p_ran_at, now()),
    case when p_duration_sec is not null and p_duration_sec >= 0 then least(p_duration_sec, 86400) end,
    v_summary,
    v_url
  );

  -- 每個任務保留最近 200 筆歷史
  delete from public.admin_backup_runs
  where id in (
    select id from public.admin_backup_runs
    where job_name = p_job_name
    order by ran_at desc, id desc
    offset 200
  );

  return true;
end;
$$;

revoke all on function public.report_backup_status(text, text, text, timestamptz, integer, text, text) from public, anon, authenticated;
grant execute on function public.report_backup_status(text, text, text, timestamptz, integer, text, text) to anon;

-- 6. Google Apps Script 同步 Gmail 狀態 RPC（只接受 64 字元專用 Token）
create or replace function public.sync_gmail_status(
  p_token           text,
  p_unread_count    integer,
  p_latest_messages jsonb default '[]'::jsonb,
  p_checked_at      timestamptz default now()
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  supplied_hash bytea;
  v_unread integer;
  v_clean jsonb := '[]'::jsonb;
begin
  if coalesce(octet_length(p_token), 0) <> 64 then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  supplied_hash := sha256(convert_to(p_token, 'UTF8'));
  if not exists (
    select 1 from ops_sync_private.sync_tokens t
    where t.source = 'gmail' and t.token_hash = supplied_hash
  ) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  v_unread := greatest(coalesce(p_unread_count, 0), 0);

  if jsonb_typeof(p_latest_messages) = 'array' then
    select coalesce(jsonb_agg(jsonb_build_object(
      'subject', left(coalesce(elem->>'subject', '（無主旨）'), 140),
      'from', left(coalesce(elem->>'from', ''), 100),
      'received_at', left(coalesce(elem->>'received_at', ''), 40)
    )), '[]'::jsonb)
    into v_clean
    from (
      select value as elem
      from jsonb_array_elements(p_latest_messages)
      where jsonb_typeof(value) = 'object'
      limit 5
    ) s;
  end if;

  insert into public.admin_gmail_status (singleton, unread_count, latest_messages, checked_at)
  values (true, v_unread, v_clean, coalesce(p_checked_at, now()))
  on conflict (singleton) do update set
    unread_count    = excluded.unread_count,
    latest_messages = excluded.latest_messages,
    checked_at      = excluded.checked_at;

  return true;
end;
$$;

revoke all on function public.sync_gmail_status(text, integer, jsonb, timestamptz) from public, anon, authenticated;
grant execute on function public.sync_gmail_status(text, integer, jsonb, timestamptz) to anon;

-- 7. 後台查詢：各頁／功能進入次數與停留時間
create or replace function public.admin_page_analytics(p_days integer default 7)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_days integer := least(greatest(coalesce(p_days, 7), 1), 90);
  v_today date := (now() at time zone 'Asia/Hong_Kong')::date;
  v_since date := v_today - (v_days - 1);
  v_tracking_since date;
  v_pages jsonb;
  v_total_visits bigint;
  v_total_seconds bigint;
begin
  if not coalesce((select public.is_admin()), false) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  select min(day) into v_tracking_since from public.app_page_usage;

  with agg as (
    select
      p.page_key,
      sum(p.visits)::bigint as visits,
      count(distinct p.user_id)::bigint as users,
      sum(p.seconds)::bigint as seconds
    from public.app_page_usage p
    join auth.users a on a.id = p.user_id
    where p.day between v_since and v_today
      and not exists (select 1 from public.founders_excluded x where x.user_id = p.user_id)
    group by p.page_key
  )
  select
    coalesce(sum(visits), 0),
    coalesce(sum(seconds), 0),
    coalesce(jsonb_agg(jsonb_build_object(
      'page', page_key,
      'visits', visits,
      'users', users,
      'seconds', seconds,
      'avg_sec_per_visit', case when visits > 0 then round(seconds::numeric / visits, 1) else 0 end,
      'avg_sec_per_user', case when users > 0 then round(seconds::numeric / users, 1) else 0 end
    ) order by visits desc, seconds desc), '[]'::jsonb)
  into v_total_visits, v_total_seconds, v_pages
  from agg;

  return jsonb_build_object(
    'days', v_days,
    'since_day', v_since,
    'today', v_today,
    'tracking_since', v_tracking_since,
    'total_visits', v_total_visits,
    'total_seconds', v_total_seconds,
    'pages', v_pages
  );
end;
$$;

revoke all on function public.admin_page_analytics(integer) from public, anon, authenticated;
grant execute on function public.admin_page_analytics(integer) to authenticated;

-- 8. 後台查詢：備份歷史紀錄與 Gmail 狀態
create or replace function public.admin_ops_history(p_limit integer default 50)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 200);
begin
  if not coalesce((select public.is_admin()), false) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  return jsonb_build_object(
    'backups', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', r.id,
        'job_name', r.job_name,
        'status', r.status,
        'ran_at', r.ran_at,
        'duration_sec', r.duration_sec,
        'summary', r.summary,
        'run_url', r.run_url
      ) order by r.ran_at desc, r.id desc)
      from (
        select * from public.admin_backup_runs
        order by ran_at desc, id desc
        limit v_limit
      ) r
    ), '[]'::jsonb),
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

revoke all on function public.admin_ops_history(integer) from public, anon, authenticated;
grant execute on function public.admin_ops_history(integer) to authenticated;

-- 9. 更新 admin_dashboard_v2()：保留所有原有欄位 + 在線 5 分鐘 + 7 日註冊 + 最新備份 + Gmail 狀態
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

commit;
