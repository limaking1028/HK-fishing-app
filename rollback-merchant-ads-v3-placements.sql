-- 回滾 migration-merchant-ads-v3-placements.sql
begin;

update public.merchant_ads
  set placement = 'merchants'
  where placement in ('shops', 'boats');

alter table public.merchant_ads
  drop constraint if exists merchant_ads_placement_check;

alter table public.merchant_ads
  add constraint merchant_ads_placement_check
  check (placement in ('home', 'weather', 'merchants'));

commit;
