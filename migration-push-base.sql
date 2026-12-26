-- =====================================================================
-- migration-push-base.sql
-- 建立 iOS / Web 推播基礎資料表與裝置登記 RPC（冪等，可安全重複執行）：
--   1. public.notification_prefs（用戶推播開關與 3 大分類偏好）
--   2. public.device_tokens（APNs / WebPush 裝置 token，啟用嚴格 RLS）
--   3. public.push_register_device(p_token, p_platform, p_token_type)
-- =====================================================================

begin;

create table if not exists public.notification_prefs (
  user_id uuid primary key references auth.users(id) on delete cascade,
  enabled boolean not null default false,
  carpool boolean not null default true,
  community boolean not null default true,
  leaderboard boolean not null default true,
  updated_at timestamptz not null default now()
);

alter table public.notification_prefs enable row level security;

drop policy if exists "notification_prefs_select_own" on public.notification_prefs;
create policy "notification_prefs_select_own"
  on public.notification_prefs for select to authenticated
  using (auth.uid() = user_id);

drop policy if exists "notification_prefs_insert_own" on public.notification_prefs;
create policy "notification_prefs_insert_own"
  on public.notification_prefs for insert to authenticated
  with check (auth.uid() = user_id);

drop policy if exists "notification_prefs_update_own" on public.notification_prefs;
create policy "notification_prefs_update_own"
  on public.notification_prefs for update to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create table if not exists public.device_tokens (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  token text not null unique,
  platform text not null check (platform in ('ios', 'android', 'web')),
  token_type text not null check (token_type in ('apns', 'fcm', 'webpush')),
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_device_tokens_user_active
  on public.device_tokens (user_id, enabled, token_type);

alter table public.device_tokens enable row level security;

drop policy if exists "device_tokens_select_own" on public.device_tokens;
create policy "device_tokens_select_own"
  on public.device_tokens for select to authenticated
  using (auth.uid() = user_id);

drop policy if exists "device_tokens_update_own" on public.device_tokens;
create policy "device_tokens_update_own"
  on public.device_tokens for update to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "device_tokens_delete_own" on public.device_tokens;
create policy "device_tokens_delete_own"
  on public.device_tokens for delete to authenticated
  using (auth.uid() = user_id);

create or replace function public.push_register_device(
  p_token text,
  p_platform text,
  p_token_type text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_token text := trim(coalesce(p_token, ''));
  v_platform text := lower(trim(coalesce(p_platform, '')));
  v_type text := lower(trim(coalesce(p_token_type, '')));
begin
  if v_uid is null then
    raise exception 'AUTH_REQUIRED';
  end if;
  if char_length(v_token) < 16 or char_length(v_token) > 4096 then
    raise exception 'INVALID_PUSH_TOKEN';
  end if;
  if v_platform not in ('ios', 'android', 'web') then
    raise exception 'INVALID_PUSH_PLATFORM';
  end if;
  if v_type not in ('apns', 'fcm', 'webpush') then
    raise exception 'INVALID_PUSH_TOKEN_TYPE';
  end if;

  insert into public.device_tokens (user_id, token, platform, token_type, enabled, updated_at)
  values (v_uid, v_token, v_platform, v_type, true, now())
  on conflict (token) do update
    set user_id = excluded.user_id,
        platform = excluded.platform,
        token_type = excluded.token_type,
        enabled = true,
        updated_at = now();
end;
$$;

revoke all on function public.push_register_device(text, text, text) from public, anon;
grant execute on function public.push_register_device(text, text, text) to authenticated;

notify pgrst, 'reload schema';

commit;
