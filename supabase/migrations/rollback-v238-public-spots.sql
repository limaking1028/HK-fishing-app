-- ============================================================
-- rollback-v238-public-spots.sql
-- 回滾 V1.9 公開釣點地圖資料表與相關 RPC
-- ============================================================

begin;

drop function if exists public.admin_public_spot_delete(uuid);
drop function if exists public.admin_public_spot_toggle(uuid, boolean);
drop function if exists public.admin_public_spot_save(jsonb);
drop function if exists public.admin_public_spot_list();
drop function if exists public.public_spots_with_stats();
drop function if exists public.haversine_meters(double precision, double precision, double precision, double precision);
drop table if exists public.public_spots;

commit;
