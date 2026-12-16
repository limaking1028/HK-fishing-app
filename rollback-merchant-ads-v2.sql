-- 回滾 migration-merchant-ads-v2.sql
begin;

alter table public.merchant_ads
  drop column if exists admin_note,
  drop column if exists cta_text,
  drop column if exists layout;

commit;
