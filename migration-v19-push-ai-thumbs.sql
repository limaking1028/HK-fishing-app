-- =====================================================================
-- Migration v19:
--   1. notification_prefs 新增 3 大類開關（carpool / community / leaderboard）
--   2. AI 認魚訓練相片獨立收集表 ai_fish_samples + 私人 bucket ai-fish-samples
--   3. RPC：ai_fish_samples_stats / ai_fish_samples_submit / ai_fish_samples_admin_list / ai_fish_samples_admin_delete
-- =====================================================================

-- 1. 簡化通知偏好：新增 3 大類欄位（保留舊欄位向下兼容）
do $$
begin
  if to_regclass('public.notification_prefs') is not null then
    alter table public.notification_prefs
      add column if not exists carpool boolean not null default true,
      add column if not exists community boolean not null default true,
      add column if not exists leaderboard boolean not null default true;
  end if;
end $$;

-- 2. 獨立私人儲存桶：ai-fish-samples（只存放 AI 訓練魚相，唔公開）
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'ai-fish-samples',
  'ai-fish-samples',
  false,
  5242880,
  array['image/jpeg', 'image/png', 'image/webp']
)
on conflict (id) do update
set public = false,
    file_size_limit = 5242880,
    allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp'];

-- 只允許已登入用戶上載到自己資料夾 {uid}/...，禁止公開讀取
drop policy if exists "ai_fish_samples_upload_own" on storage.objects;
create policy "ai_fish_samples_upload_own"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'ai-fish-samples'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists "ai_fish_samples_delete_admin" on storage.objects;
create policy "ai_fish_samples_delete_admin"
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'ai-fish-samples'
    and exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin = true)
  );

-- 3. AI 認魚訓練樣本資料表（完全獨立於 catches 與排行榜）
create table if not exists public.ai_fish_samples (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  species text not null check (char_length(trim(species)) between 1 and 60),
  storage_path text not null unique,
  status text not null default 'collected' check (status in ('collected', 'verified', 'rejected')),
  created_at timestamptz not null default now()
);

create index if not exists idx_ai_fish_samples_species
  on public.ai_fish_samples (species) where status <> 'rejected';
create index if not exists idx_ai_fish_samples_user_created
  on public.ai_fish_samples (user_id, created_at desc);

alter table public.ai_fish_samples enable row level security;
revoke all on table public.ai_fish_samples from public, anon, authenticated;

-- 4. 查詢統計（全港總數、目標 3000、個人貢獻數、今日餘額、各魚種張數）
create or replace function public.ai_fish_samples_stats()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_total integer := 0;
  v_mine integer := 0;
  v_today integer := 0;
  v_daily_limit constant integer := 30;
  v_goal constant integer := 3000;
  v_hk_today date := (now() at time zone 'Asia/Hong_Kong')::date;
  v_species jsonb := '{}'::jsonb;
begin
  select count(*)::int into v_total
  from public.ai_fish_samples
  where status <> 'rejected';

  select coalesce(jsonb_object_agg(species, cnt), '{}'::jsonb) into v_species
  from (
    select species, count(*)::int as cnt
    from public.ai_fish_samples
    where status <> 'rejected'
    group by species
  ) s;

  if v_uid is not null then
    select count(*)::int into v_mine
    from public.ai_fish_samples
    where user_id = v_uid and status <> 'rejected';

    select count(*)::int into v_today
    from public.ai_fish_samples
    where user_id = v_uid
      and (created_at at time zone 'Asia/Hong_Kong')::date = v_hk_today;
  end if;

  return jsonb_build_object(
    'total_count', v_total,
    'goal_count', v_goal,
    'my_count', v_mine,
    'daily_limit', v_daily_limit,
    'daily_used', v_today,
    'daily_remaining', greatest(0, v_daily_limit - v_today),
    'species_counts', v_species
  );
end;
$$;

-- 5. 批量提交 AI 訓練魚相（驗證身份、路徑歸屬與每日 30 張上限）
create or replace function public.ai_fish_samples_submit(
  p_species text,
  p_paths text[]
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_species text := trim(coalesce(p_species, ''));
  v_daily_limit constant integer := 30;
  v_hk_today date := (now() at time zone 'Asia/Hong_Kong')::date;
  v_today integer := 0;
  v_clean_paths text[];
  v_inserted integer := 0;
  v_path text;
begin
  if v_uid is null then
    raise exception 'AUTH_REQUIRED';
  end if;

  if v_species = '' or char_length(v_species) > 60 or v_species in ('其他', '其他魚種', '未知', '未知魚種') then
    raise exception 'AI_SAMPLE_BAD_SPECIES';
  end if;

  select array_agg(distinct trim(x))
  into v_clean_paths
  from unnest(coalesce(p_paths, array[]::text[])) as x
  where trim(coalesce(x, '')) <> '';

  if v_clean_paths is null or array_length(v_clean_paths, 1) is null then
    raise exception 'AI_SAMPLE_NO_PATHS';
  end if;

  if array_length(v_clean_paths, 1) > 10 then
    raise exception 'AI_SAMPLE_BATCH_LIMIT';
  end if;

  -- 確保每條路徑都屬於當前用戶資料夾
  foreach v_path in array v_clean_paths loop
    if position(v_uid::text || '/' in v_path) <> 1 or position('..' in v_path) > 0 then
      raise exception 'AI_SAMPLE_BAD_PATH';
    end if;
  end loop;

  select count(*)::int into v_today
  from public.ai_fish_samples
  where user_id = v_uid
    and (created_at at time zone 'Asia/Hong_Kong')::date = v_hk_today;

  if v_today + array_length(v_clean_paths, 1) > v_daily_limit then
    raise exception 'AI_SAMPLE_DAILY_LIMIT';
  end if;

  insert into public.ai_fish_samples (user_id, species, storage_path)
  select v_uid, v_species, p
  from unnest(v_clean_paths) as p
  on conflict (storage_path) do nothing;

  get diagnostics v_inserted = row_count;

  return public.ai_fish_samples_stats() || jsonb_build_object('inserted', v_inserted);
end;
$$;

-- 6. 管理員檢視／移除不合規格樣本
create or replace function public.ai_fish_samples_admin_delete(p_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  if not exists (select 1 from public.profiles where id = auth.uid() and is_admin = true) then
    raise exception 'FORBIDDEN';
  end if;
  update public.ai_fish_samples set status = 'rejected' where id = p_id;
  return found;
end;
$$;

revoke all on function public.ai_fish_samples_stats() from public;
grant execute on function public.ai_fish_samples_stats() to anon, authenticated;

revoke all on function public.ai_fish_samples_submit(text, text[]) from public, anon;
grant execute on function public.ai_fish_samples_submit(text, text[]) to authenticated;

revoke all on function public.ai_fish_samples_admin_delete(uuid) from public, anon;
grant execute on function public.ai_fish_samples_admin_delete(uuid) to authenticated;
