-- ============================================================
-- migration-v237-entry-analytics-v19.sql
-- V1.9 入口來源與關鍵動作點擊統計（完全自給自足、可重複執行 idempotent）
-- 若目標庫（如測試版 Supabase）尚未建立 app_entry_clicks，會自動建立表、索引、RLS 與後台查詢 RPC；
-- 若已建立（如正式版），則安全擴充 V1.9 6 個新漏斗 key。
-- 回滾請執行 rollback-v237-entry-analytics-v19.sql。
-- ============================================================

begin;

create table if not exists public.app_entry_clicks (
  day date not null,
  entry_key text not null,
  clicks integer not null default 0 check (clicks >= 0),
  updated_at timestamptz not null default now(),
  primary key (day, entry_key)
);

create index if not exists app_entry_clicks_day_idx
  on public.app_entry_clicks (day desc);

alter table public.app_entry_clicks enable row level security;
revoke all on table public.app_entry_clicks from public, anon, authenticated;

alter table public.app_entry_clicks
  drop constraint if exists app_entry_clicks_key_check;

alter table public.app_entry_clicks
  add constraint app_entry_clicks_key_check check (
    entry_key in (
      'carpool_from_home',
      'carpool_from_community',
      'carpool_from_merchant',
      'ai_from_home',
      'ai_from_pokedex',
      'cel_view_rank',
      'cel_share_wa',
      'guest_browse_click',
      'ai_home_open',
      'ai_home_to_record',
      'ai_home_donate_sample',
      'map_public_spot_open',
      'map_spot_start_trip',
      'map_spot_nav'
    )
  );

-- 1. 前端靜默上報入口點擊（支援訪客及登入用戶；自動排除管理員帳號）
create or replace function public.track_entry_click(p_entry text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_key text := lower(btrim(coalesce(p_entry, '')));
  v_day date := (now() at time zone 'Asia/Hong_Kong')::date;
begin
  if v_key not in (
    'carpool_from_home',
    'carpool_from_community',
    'carpool_from_merchant',
    'ai_from_home',
    'ai_from_pokedex',
    'cel_view_rank',
    'cel_share_wa',
    'guest_browse_click',
    'ai_home_open',
    'ai_home_to_record',
    'ai_home_donate_sample',
    'map_public_spot_open',
    'map_spot_start_trip',
    'map_spot_nav'
  ) then
    return;
  end if;

  if auth.uid() is not null and public.is_admin() then
    return;
  end if;

  insert into public.app_entry_clicks (day, entry_key, clicks, updated_at)
  values (v_day, v_key, 1, now())
  on conflict (day, entry_key) do update set
    clicks = least(public.app_entry_clicks.clicks + 1, 50000),
    updated_at = now();

  if random() < 0.01 then
    delete from public.app_entry_clicks where day < (v_day - 365);
  end if;
end;
$$;

revoke all on function public.track_entry_click(text) from public;
grant execute on function public.track_entry_click(text) to anon, authenticated;

-- 2. 後台查詢入口來源點擊統計（僅限管理員）
create or replace function public.admin_entry_analytics(p_days integer default 7)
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
  v_total bigint;
  v_entries jsonb;
begin
  if not public.is_admin() then
    raise exception 'forbidden';
  end if;

  select min(day) into v_tracking_since from public.app_entry_clicks;

  select coalesce(sum(clicks), 0) into v_total
  from public.app_entry_clicks
  where day between v_since and v_today;

  select coalesce(jsonb_agg(row_obj order by clicks desc, entry_key asc), '[]'::jsonb)
  into v_entries
  from (
    select
      entry_key,
      sum(clicks)::bigint as clicks,
      jsonb_build_object(
        'entry', entry_key,
        'clicks', sum(clicks)::bigint
      ) as row_obj
    from public.app_entry_clicks
    where day between v_since and v_today
    group by entry_key
  ) t;

  return jsonb_build_object(
    'days', v_days,
    'since', to_char(v_since, 'YYYY-MM-DD'),
    'today', to_char(v_today, 'YYYY-MM-DD'),
    'tracking_since', case when v_tracking_since is not null then to_char(v_tracking_since, 'YYYY-MM-DD') else null end,
    'total_clicks', v_total,
    'entries', v_entries
  );
end;
$$;

revoke all on function public.admin_entry_analytics(integer) from public, anon;
grant execute on function public.admin_entry_analytics(integer) to authenticated;

commit;
