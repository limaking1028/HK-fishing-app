-- 釣港：漁具店／船家名錄 v1
-- 只可由主人批准後喺測試庫 qyijyrcbzalvqiautvjf 執行。
-- 正式庫 lucizjohiycxdynrkjus 未獲另一次批准前唔准套用。Codex 唔准執行。
-- 依賴 v112 嘅 public.is_admin()。

begin;

create table if not exists public.merchants (
  id uuid primary key default gen_random_uuid(),
  type text not null check (type in ('shop', 'boat')),
  name text not null check (btrim(name) <> ''),
  region text not null check (btrim(region) <> ''),
  address text not null default '',
  hours text not null default '',
  whatsapp text not null default '',
  tags text[] not null default '{}',
  photo_url text,
  offer_text text not null default '',
  departure text not null default '',
  methods text[] not null default '{}',
  is_active boolean not null default true,
  is_featured boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists merchants_active_type_region_created_idx
  on public.merchants (type, region, created_at desc, id) where is_active;

create or replace function public.merchants_touch_updated_at()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.updated_at := clock_timestamp();
  return new;
end;
$$;

drop trigger if exists merchants_updated_at on public.merchants;
create trigger merchants_updated_at before update on public.merchants
  for each row execute function public.merchants_touch_updated_at();

alter table public.merchants enable row level security;
revoke all on table public.merchants from public, anon, authenticated;
grant select on table public.merchants to anon, authenticated;
grant insert, update, delete on table public.merchants to authenticated;

drop policy if exists merchants_read_active on public.merchants;
create policy merchants_read_active on public.merchants
  for select to anon, authenticated using (is_active);

drop policy if exists merchants_admin_read on public.merchants;
create policy merchants_admin_read on public.merchants
  for select to authenticated using ((select public.is_admin()));

drop policy if exists merchants_admin_insert on public.merchants;
create policy merchants_admin_insert on public.merchants
  for insert to authenticated with check ((select public.is_admin()));

drop policy if exists merchants_admin_update on public.merchants;
create policy merchants_admin_update on public.merchants
  for update to authenticated using ((select public.is_admin()))
  with check ((select public.is_admin()));

drop policy if exists merchants_admin_delete on public.merchants;
create policy merchants_admin_delete on public.merchants
  for delete to authenticated using ((select public.is_admin()));

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('merchant-photos', 'merchant-photos', true, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

-- 公開 bucket 用物件網址直接讀相；列舉、上傳、更換及刪除只限管理員。
drop policy if exists merchants_admin_photos on storage.objects;
create policy merchants_admin_photos on storage.objects
  for all to authenticated
  using (bucket_id = 'merchant-photos' and (select public.is_admin()))
  with check (bucket_id = 'merchant-photos' and (select public.is_admin()));

commit;
