-- 回滾 migration-merchant-ads.sql（只可喺測試庫套用）
begin;

drop function if exists public.increment_merchant_ad_click(uuid);
drop table if exists public.merchant_ads;

commit;
