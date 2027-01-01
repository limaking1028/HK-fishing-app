-- 釣港：回退漁具店／船家名錄 v2（會刪除 v2 欄位內嘅資料）。

begin;

alter table public.merchants
  drop column if exists specialties,
  drop column if exists capacity,
  drop column if exists trip_types,
  drop column if exists departure_pier,
  drop column if exists price_from,
  drop column if exists instagram_url,
  drop column if exists facebook_url;

commit;
