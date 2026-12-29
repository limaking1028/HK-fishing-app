-- ============================================================
-- 回滾：migration-entry-click-analytics.sql
-- ============================================================

begin;

drop function if exists public.admin_entry_analytics(integer);
drop function if exists public.track_entry_click(text);
drop table if exists public.app_entry_clicks;

commit;
