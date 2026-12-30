-- ============================================================
-- 回滾 migration-v235-ai-identify.sql
-- 注意：刪除 ai_identify_logs / ai_identify_daily_bonus / ai_identify_settings；
-- 保留 ai_fish_samples 現有已收集樣本資料（僅移除新增欄位）。
-- ============================================================

begin;

drop function if exists public.admin_ai_identify_settings_save(boolean, integer, integer, integer, text);
drop function if exists public.admin_ai_identify_overview(integer);
drop function if exists public.ai_fish_samples_admin_relabel(uuid, text);
drop function if exists public.ai_identify_link_catch(uuid, text, uuid, text, boolean, text);
drop function if exists public.ai_identify_link_catch(uuid, text, uuid, text, boolean);
drop function if exists public.ai_identify_complete_log(uuid, text, boolean, boolean, text, boolean, text, text, jsonb, text, integer, text, integer, integer, integer);
drop function if exists public.ai_identify_complete_log(uuid, text, boolean, boolean, text, boolean, text, text, jsonb, text, integer, text);
drop function if exists public.ai_identify_consume_quota(uuid);
drop function if exists public.ai_identify_claim_bonus(text);
drop function if exists public.ai_identify_quota_status();
drop function if exists public.ai_fish_samples_submit_v2(text, text[], text[]);
drop function if exists public.ai_fish_samples_check_duplicates(text[]);
drop function if exists public.dhash_distance(text, text);

drop table if exists public.business_admin_meta;
drop table if exists public.ai_identify_logs;
drop table if exists public.ai_identify_daily_bonus;
drop table if exists public.ai_identify_settings;

do $$
begin
  if to_regclass('public.ai_fish_samples') is not null then
    drop index if exists public.ai_fish_samples_user_dhash_idx;
    drop index if exists public.ai_fish_samples_source_idx;
    alter table public.ai_fish_samples
      drop constraint if exists ai_fish_samples_source_check,
      drop column if exists image_dhash,
      drop column if exists source,
      drop column if exists catch_id,
      drop column if exists ai_predicted_species;
  end if;
end;
$$;

commit;
