-- 還原 migration-v24-carpool-regions.sql
begin;

drop function if exists public.admin_set_carpool_regions(text[]);
drop function if exists public.carpool_get_regions();
delete from public.app_config where key = 'carpool_regions';

notify pgrst, 'reload schema';

commit;
