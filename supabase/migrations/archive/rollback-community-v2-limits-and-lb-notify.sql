-- 回滾 migration-community-v2-limits-and-lb-notify.sql
begin;

drop trigger if exists community_on_lb_approved on public.lb_catch_approval;
drop function if exists public.community_on_lb_approved();
drop index if exists public.community_notifications_lb_approved_once;
delete from public.community_notifications where kind = 'lb_approved';

alter table public.community_notifications
  drop constraint if exists community_notifications_kind_check;
alter table public.community_notifications
  add constraint community_notifications_kind_check
  check (kind in ('like', 'comment', 'lb_like'));

alter table public.community_notifications
  drop constraint if exists community_notifications_check;
alter table public.community_notifications
  add constraint community_notifications_check
  check (
    (kind = 'comment' and post_id is not null and comment_id is not null)
    or (kind = 'like' and post_id is not null and comment_id is null)
    or (kind = 'lb_like' and post_id is null and comment_id is null and lb_board in ('biggest', 'quantity', 'species') and lb_target is not null)
  );

alter table public.community_notifications
  drop column if exists lb_meta;

commit;
