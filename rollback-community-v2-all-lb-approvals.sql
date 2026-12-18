-- 回滾 migration-community-v2-all-lb-approvals.sql
begin;

do $$
begin
  if to_regclass('public.lb_species_review') is not null then
    drop trigger if exists community_on_species_approved on public.lb_species_review;
  end if;
  if to_regclass('public.lb_review') is not null then
    drop trigger if exists community_on_bulk_approved on public.lb_review;
  end if;
end $$;

drop function if exists public.community_on_species_approved();
drop function if exists public.community_on_bulk_approved();

drop trigger if exists community_on_lb_approved on public.lb_catch_approval;
create trigger community_on_lb_approved after insert on public.lb_catch_approval
  for each row execute function public.community_on_lb_approved();

commit;
