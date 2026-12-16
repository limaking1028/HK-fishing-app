-- 只可由主人批准後套用。
-- 輕量商家廣告／贊助版位系統（免第三方廣告 SDK，後台改內容與檔期即時生效）。
-- 唔好喺正式庫套用，先喺測試庫驗證。
begin;

create table if not exists public.merchant_ads (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(trim(title)) between 1 and 80),
  subtitle text not null default '' check (char_length(subtitle) <= 140),
  badge_text text not null default '合作商戶' check (char_length(badge_text) <= 20),
  placement text not null check (placement in ('home', 'weather', 'merchants')),
  image_url text check (image_url is null or image_url ~ '^https://'),
  link_url text check (link_url is null or link_url ~ '^https://'),
  starts_at timestamptz,
  ends_at timestamptz,
  priority int not null default 0,
  is_active boolean not null default true,
  clicks int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (starts_at is null or ends_at is null or ends_at >= starts_at)
);

create index if not exists merchant_ads_active_placement_idx
  on public.merchant_ads (placement, priority desc, created_at desc)
  where is_active = true;

alter table public.merchant_ads enable row level security;
revoke all on table public.merchant_ads from public, anon, authenticated;
grant select on table public.merchant_ads to anon, authenticated;
grant insert, update, delete on table public.merchant_ads to authenticated;

drop policy if exists "merchant_ads public active read" on public.merchant_ads;
create policy "merchant_ads public active read" on public.merchant_ads
  for select to anon, authenticated
  using (
    (is_active = true
      and (starts_at is null or starts_at <= now())
      and (ends_at is null or ends_at >= now()))
    or exists (select 1 from public.users u where u.id = auth.uid() and u.is_admin = true)
  );

drop policy if exists "merchant_ads admin write" on public.merchant_ads;
create policy "merchant_ads admin write" on public.merchant_ads
  for all to authenticated
  using (exists (select 1 from public.users u where u.id = auth.uid() and u.is_admin = true))
  with check (exists (select 1 from public.users u where u.id = auth.uid() and u.is_admin = true));

create or replace function public.increment_merchant_ad_click(p_ad_id uuid)
returns void language sql volatile security definer set search_path = '' as $$
  update public.merchant_ads
  set clicks = clicks + 1
  where id = p_ad_id
    and is_active = true
    and (starts_at is null or starts_at <= now())
    and (ends_at is null or ends_at >= now());
$$;

revoke all on function public.increment_merchant_ad_click(uuid) from public, anon, authenticated;
grant execute on function public.increment_merchant_ad_click(uuid) to anon, authenticated;

commit;
