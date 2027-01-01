-- 只可由主人批准後套用。
-- 商家廣告系統 v3：細分漁具店置頂（shops）與船家置頂（boats），保留舊 merchants 兼容。
begin;

alter table public.merchant_ads
  drop constraint if exists merchant_ads_placement_check;

alter table public.merchant_ads
  add constraint merchant_ads_placement_check
  check (placement in ('home', 'weather', 'merchants', 'shops', 'boats'));

commit;
