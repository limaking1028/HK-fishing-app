-- 回滾 migration-lb-like-notifications.sql（只可喺測試庫套用）
begin;

drop trigger if exists community_notify_lb_like on public.lb_likes;
drop function if exists public.community_notify_lb_like();
drop index if exists public.community_notifications_lb_like_once;

delete from public.community_notifications where kind = 'lb_like' or post_id is null;

alter table public.community_notifications
  drop constraint if exists community_notifications_check,
  drop constraint if exists community_notifications_kind_check,
  drop column if exists lb_board,
  drop column if exists lb_target,
  alter column post_id set not null;

alter table public.community_notifications
  add constraint community_notifications_kind_check check (kind in ('like', 'comment')),
  add constraint community_notifications_check check ((kind = 'comment') = (comment_id is not null));

create or replace function public.community_notification_count()
returns integer language sql stable security definer set search_path = '' as $$
  select count(*)::integer
  from public.community_notifications n
  join public.community_posts p on p.id = n.post_id
  left join public.community_comments c on c.id = n.comment_id
  where n.user_id = auth.uid() and n.read_at is null
    and p.deleted_at is null and public.community_post_visible(p)
    and public.community_account_visible(n.actor_id)
    and (n.kind = 'like' or (c.id is not null and c.deleted_at is null));
$$;

create or replace function public.community_notifications()
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(to_jsonb(item) order by item.created_at desc, item.id desc), '[]'::jsonb)
  from (
    select n.id, n.kind, n.post_id, coalesce(u.display_name, '釣友') as actor_name,
      c.body, n.created_at, (n.read_at is not null) as "read"
    from public.community_notifications n
    join public.community_posts p on p.id = n.post_id
    left join public.community_comments c on c.id = n.comment_id
    left join public.users u on u.id = n.actor_id
    where n.user_id = auth.uid()
      and p.deleted_at is null and public.community_post_visible(p)
      and public.community_account_visible(n.actor_id)
      and (n.kind = 'like' or (c.id is not null and c.deleted_at is null))
    order by n.created_at desc, n.id desc
    limit 50
  ) item;
$$;

revoke all on function public.community_notification_count(), public.community_notifications() from public, anon, authenticated;
grant execute on function public.community_notification_count(), public.community_notifications() to authenticated;

commit;
