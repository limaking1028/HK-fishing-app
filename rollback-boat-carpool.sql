-- 回滾：釣港船家／用戶拼船（夾船）系統 v1（MVP）
-- 只可由主人批准後喺測試庫 qyijyrcbzalvqiautvjf 執行。

begin;

-- 1. 移除拼船相關通知記錄並還原 community_notifications 限制與 RPC
delete from public.community_notifications
where kind in (
  'carpool_request', 'carpool_confirmed', 'carpool_declined', 'carpool_cancelled', 'carpool_withdrawn',
  'carpool_reminder', 'carpool_reschedule',
  'carpool_boat_inquiry', 'carpool_boat_status'
);

create or replace function public.community_notification_count()
returns integer language sql stable security definer set search_path = '' as $$
  select count(*)::integer
  from public.community_notifications n
  left join public.community_posts p on p.id = n.post_id
  left join public.community_comments c on c.id = n.comment_id
  where n.user_id = auth.uid() and n.read_at is null
    and (
      n.kind = 'lb_approved'
      or (
        public.community_account_visible(n.actor_id)
        and (
          n.kind = 'lb_like'
          or (
            p.id is not null and p.deleted_at is null and public.community_post_visible(p)
            and (n.kind = 'like' or (c.id is not null and c.deleted_at is null))
          )
        )
      )
    );
$$;

create or replace function public.community_notifications()
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(to_jsonb(item) order by item.created_at desc, item.id desc), '[]'::jsonb)
  from (
    select n.id, n.kind, n.post_id, n.lb_board, n.lb_target, n.lb_meta,
      coalesce(u.display_name, '釣友') as actor_name,
      c.body, n.created_at, (n.read_at is not null) as "read"
    from public.community_notifications n
    left join public.community_posts p on p.id = n.post_id
    left join public.community_comments c on c.id = n.comment_id
    left join public.users u on u.id = n.actor_id
    where n.user_id = auth.uid()
      and (
        n.kind = 'lb_approved'
        or (
          public.community_account_visible(n.actor_id)
          and (
            n.kind = 'lb_like'
            or (
              p.id is not null and p.deleted_at is null and public.community_post_visible(p)
              and (n.kind = 'like' or (c.id is not null and c.deleted_at is null))
            )
          )
        )
      )
    order by n.created_at desc, n.id desc
    limit 50
  ) item;
$$;

revoke all on function public.community_notification_count(), public.community_notifications() from public, anon, authenticated;
grant execute on function public.community_notification_count(), public.community_notifications() to authenticated;

alter table public.community_notifications
  drop constraint if exists community_notifications_kind_check,
  drop constraint if exists community_notifications_check,
  drop column if exists carpool_id,
  drop column if exists carpool_meta;

alter table public.community_notifications
  add constraint community_notifications_kind_check
  check (kind in ('like', 'comment', 'lb_like', 'lb_approved'));

alter table public.community_notifications
  add constraint community_notifications_check
  check (
    (kind = 'comment' and post_id is not null and comment_id is not null)
    or (kind = 'like' and post_id is not null and comment_id is null)
    or (kind = 'lb_like' and post_id is null and comment_id is null and lb_board in ('biggest', 'quantity', 'species') and lb_target is not null)
    or (kind = 'lb_approved' and post_id is null and comment_id is null and lb_target is not null)
  );

-- 2. 移除拼船 RPC 與內部輔助函數
drop function if exists public.carpool_captain_respond_inquiry(uuid, text, text);
drop function if exists public.carpool_merchant_overview(uuid);
drop function if exists public.carpool_verified_boats(text);
drop function if exists public.carpool_last_trip();
drop function if exists public.carpool_save_captain_template(uuid, text, text);
drop function if exists public.carpool_notify_confirmed(uuid, text, text);
drop function if exists public.carpool_toggle_deposit(uuid, boolean);
drop function if exists public.carpool_report(uuid, text, text);
drop function if exists public.carpool_cancel(uuid, text);
drop function if exists public.carpool_update_seats(uuid, integer, boolean);
drop function if exists public.carpool_withdraw(uuid);
drop function if exists public.carpool_respond(uuid, text);
drop function if exists public.carpool_apply(uuid, integer, text, text);
drop function if exists public.carpool_create(text, date, text, text, text, text, integer, text, integer, integer, text, text, uuid, text, text, text);
drop function if exists public.carpool_create(text, date, text, text, text, text, integer, text, integer, integer, text, text, uuid, text, text);
drop function if exists public.carpool_create(text, date, text, text, text, text, integer, text, integer, integer, text, text, uuid, text);
drop function if exists public.carpool_detail(uuid);
drop function if exists public.carpool_list(text, text, uuid, boolean);
drop function if exists public.carpool_my_merchant_boats();
drop function if exists public.carpool_sync_status(uuid);
drop function if exists public.carpool_is_blocked(uuid, uuid);
drop function if exists public.carpool_normalize_whatsapp(text);

-- 3. 移除拼船資料表與 merchants 擴充欄位
drop table if exists public.boat_carpool_reports;
drop table if exists public.boat_carpool_bookings;
drop table if exists public.boat_carpool_contacts;
drop table if exists public.boat_carpools;

drop index if exists public.merchants_owner_user_idx;
alter table public.merchants
  drop column if exists owner_user_id,
  drop column if exists carpool_payment_template,
  drop column if exists carpool_meeting_note,
  drop column if exists carpool_verified_until;

commit;
