-- 只可由主人批准後套用。
-- 依賴 migration-community-user-posts.sql（同 migration-community-post-round2.sql、migration-community-post-round3.sql）。
-- 唔好喺正式庫套用。
begin;

create table if not exists public.community_notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  actor_id uuid not null references auth.users(id) on delete cascade,
  kind text not null check (kind in ('like', 'comment')),
  post_id uuid not null references public.community_posts(id) on delete cascade,
  comment_id uuid references public.community_comments(id) on delete cascade,
  created_at timestamptz not null default now(),
  read_at timestamptz,
  check ((kind = 'comment') = (comment_id is not null))
);

create unique index if not exists community_notifications_like_once
  on public.community_notifications (user_id, actor_id, post_id) where kind = 'like';
create index if not exists community_notifications_recipient_created
  on public.community_notifications (user_id, created_at desc);

alter table public.community_notifications enable row level security;
revoke all on table public.community_notifications from public, anon, authenticated;

create or replace function public.community_notify_post_like()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.community_notifications (user_id, actor_id, kind, post_id)
  select p.user_id, new.user_id, 'like', p.id
  from public.community_posts p
  where p.id = new.post_id and p.user_id <> new.user_id
    and p.deleted_at is null and public.community_account_visible(p.user_id)
  on conflict do nothing;
  return new;
end;
$$;
revoke execute on function public.community_notify_post_like() from public, anon, authenticated;

create or replace function public.community_notify_post_comment()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.community_notifications (user_id, actor_id, kind, post_id, comment_id)
  select p.user_id, new.user_id, 'comment', p.id, new.id
  from public.community_posts p
  where p.id = new.post_id and p.user_id <> new.user_id
    and p.deleted_at is null and public.community_account_visible(p.user_id)
  on conflict do nothing;
  return new;
end;
$$;
revoke execute on function public.community_notify_post_comment() from public, anon, authenticated;

drop trigger if exists community_notify_post_like on public.community_likes;
create trigger community_notify_post_like after insert on public.community_likes
  for each row when (new.post_id is not null) execute function public.community_notify_post_like();

drop trigger if exists community_notify_post_comment on public.community_comments;
create trigger community_notify_post_comment after insert on public.community_comments
  for each row when (new.post_id is not null) execute function public.community_notify_post_comment();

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

create or replace function public.community_notifications_read()
returns void language sql volatile security definer set search_path = '' as $$
  update public.community_notifications
  set read_at = now()
  where user_id = auth.uid() and read_at is null;
$$;

revoke all on function public.community_notification_count(), public.community_notifications(),
  public.community_notifications_read() from public, anon, authenticated;
grant execute on function public.community_notification_count(), public.community_notifications(),
  public.community_notifications_read() to authenticated;

commit;
