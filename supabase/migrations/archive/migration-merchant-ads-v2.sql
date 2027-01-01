-- 只可由主人批准後套用。
-- 商家廣告系統 v2：新增版式（compact/banner）、行動按鈕文字（cta_text）及後台內部備註（admin_note）。
-- 向後兼容，唔會影響現有廣告資料。
begin;

alter table public.merchant_ads
  add column if not exists layout text not null default 'compact' check (layout in ('compact', 'banner')),
  add column if not exists cta_text text not null default '' check (char_length(cta_text) <= 24),
  add column if not exists admin_note text not null default '' check (char_length(admin_note) <= 300);

commit;
