-- 釣港：漁具店／船家名錄 v2。先套用 migration-merchants-v1.sql。
-- v1 嘅 RLS、表級 grants 同 updated_at trigger 繼續適用。

begin;

alter table public.merchants
  add column if not exists facebook_url text check (facebook_url ~ '^https://[^/[:space:]?#]+[^[:space:]]*$'),
  add column if not exists instagram_url text check (instagram_url ~ '^https://[^/[:space:]?#]+[^[:space:]]*$'),
  add column if not exists price_from integer check (price_from >= 0),
  add column if not exists departure_pier text,
  add column if not exists trip_types text[],
  add column if not exists capacity integer check (capacity > 0),
  add column if not exists specialties text[];

commit;
