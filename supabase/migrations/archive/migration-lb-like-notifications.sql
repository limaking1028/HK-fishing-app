-- 只可由主人批准後套用。
-- 依賴 migration-community-notifications.sql 同 migration-v159-weight-proof-review.sql。
-- 唔好喺正式庫套用，先喺測試庫驗證。
begin;

alter table public.community_notifications
  alter column post_id drop not null;

alter table public.community_notifications
  add column if not exists lb_board text,
  add column if not exists lb_target uuid;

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

create unique index if not exists community_notifications_lb_like_once
  on public.community_notifications (user_id, actor_id, lb_board, lb_target) where kind = 'lb_like';

create or replace function public.community_notify_lb_like()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_recipient uuid;
begin
  if new.board = 'biggest' then
    select c.user_id into v_recipient
    from public.catches c
    where c.id = new.target;
  else
    select u.id into v_recipient
    from public.users u
    where u.public_id = new.target;
  end if;

  if v_recipient is not null
     and v_recipient <> new.user_id
     and public.community_account_visible(v_recipient) then
    insert into public.community_notifications (user_id, actor_id, kind, lb_board, lb_target)
    values (v_recipient, new.user_id, 'lb_like', new.board, new.target)
    on conflict do nothing;
  end if;
  return new;
end;
$$;
revoke execute on function public.community_notify_lb_like() from public, anon, authenticated;

drop trigger if exists community_notify_lb_like on public.lb_likes;
create trigger community_notify_lb_like after insert on public.lb_likes
  for each row execute function public.community_notify_lb_like();

create or replace function public.community_notification_count()
returns integer language sql stable security definer set search_path = '' as $$
  select count(*)::integer
  from public.community_notifications n
  left join public.community_posts p on p.id = n.post_id
  left join public.community_comments c on c.id = n.comment_id
  where n.user_id = auth.uid() and n.read_at is null
    and public.community_account_visible(n.actor_id)
    and (
      n.kind = 'lb_like'
      or (
        p.id is not null and p.deleted_at is null and public.community_post_visible(p)
        and (n.kind = 'like' or (c.id is not null and c.deleted_at is null))
      )
    );
$$;

create or replace function public.community_notifications()
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(to_jsonb(item) order by item.created_at desc, item.id desc), '[]'::jsonb)
  from (
    select n.id, n.kind, n.post_id, n.lb_board, n.lb_target,
      coalesce(u.display_name, '釣友') as actor_name,
      c.body, n.created_at, (n.read_at is not null) as "read"
    from public.community_notifications n
    left join public.community_posts p on p.id = n.post_id
    left join public.community_comments c on c.id = n.comment_id
    left join public.users u on u.id = n.actor_id
    where n.user_id = auth.uid()
      and public.community_account_visible(n.actor_id)
      and (
        n.kind = 'lb_like'
        or (
          p.id is not null and p.deleted_at is null and public.community_post_visible(p)
          and (n.kind = 'like' or (c.id is not null and c.deleted_at is null))
        )
      )
    order by n.created_at desc, n.id desc
    limit 50
  ) item;
$$;

revoke all on function public.community_notification_count(), public.community_notifications() from public, anon, authenticated;
grant execute on function public.community_notification_count(), public.community_notifications() to authenticated;

commit;
