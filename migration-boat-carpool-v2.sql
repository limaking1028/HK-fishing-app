-- 釣港：船家／用戶拼船（夾船）系統 v2 增量升級（可直接覆蓋跑喺已執行 v1 嘅測試庫）
-- ⚠️ 只可喺測試庫 qyijyrcbzalvqiautvjf 執行；正式庫 lucizjohiycxdynrkjus 未獲另一次批准前唔准套用。
-- 新增：
--   1. boat_carpools.share_type（釣友夾船：租艇均分 / 已訂船搵腳）、method 改可選（表單已刪釣法）
--   2. boat_carpool_bookings.deposit_paid / deposit_paid_at（船家收訂金打剔記帳）
--   3. merchants.carpool_payment_template / carpool_meeting_note / carpool_verified_until（FPS 收訂模板＋認證到期日預留）
--   4. 通知擴充 carpool_reminder / carpool_reschedule（團長一鍵通知全體已確認團員）
--   5. 新增 RPC：carpool_toggle_deposit、carpool_notify_confirmed、carpool_save_captain_template、carpool_last_trip
--   6. carpool_list 認證船家（boat_direct）置頂優先排序

begin;

-- 1. merchants 擴充：船家收款／集合預設模板 ＋ 認證到期日（未來收費管理預留）
alter table public.merchants
  add column if not exists carpool_payment_template text not null default '',
  add column if not exists carpool_meeting_note text not null default '',
  add column if not exists carpool_verified_until timestamptz;

-- 2. boat_carpools 擴充：夾船類型 ＋ method 改為可選（表單移除釣法）
alter table public.boat_carpools
  add column if not exists share_type text not null default 'boat_join';

alter table public.boat_carpools
  drop constraint if exists boat_carpools_share_type_check;
alter table public.boat_carpools
  add constraint boat_carpools_share_type_check
  check (share_type in ('boat_join', 'charter_split'));

alter table public.boat_carpools
  drop constraint if exists boat_carpools_method_check;
alter table public.boat_carpools
  alter column method set default '';
alter table public.boat_carpools
  add constraint boat_carpools_method_check
  check (char_length(method) <= 40);

-- 3. boat_carpool_bookings 擴充：收訂金記帳（純船家標記，不經 App 收費）
alter table public.boat_carpool_bookings
  add column if not exists deposit_paid boolean not null default false,
  add column if not exists deposit_paid_at timestamptz;

-- 4. community_notifications 擴充：出發提醒／改期通知
alter table public.community_notifications
  drop constraint if exists community_notifications_kind_check;
alter table public.community_notifications
  add constraint community_notifications_kind_check
  check (kind in (
    'like', 'comment', 'lb_like', 'lb_approved',
    'carpool_request', 'carpool_confirmed', 'carpool_declined', 'carpool_cancelled', 'carpool_withdrawn',
    'carpool_reminder', 'carpool_reschedule'
  ));

alter table public.community_notifications
  drop constraint if exists community_notifications_check;
alter table public.community_notifications
  add constraint community_notifications_check
  check (
    (kind = 'comment' and post_id is not null and comment_id is not null)
    or (kind = 'like' and post_id is not null and comment_id is null)
    or (kind = 'lb_like' and post_id is null and comment_id is null and lb_board in ('biggest', 'quantity', 'species') and lb_target is not null)
    or (kind = 'lb_approved' and post_id is null and comment_id is null and lb_target is not null)
    or (kind in (
          'carpool_request', 'carpool_confirmed', 'carpool_declined', 'carpool_cancelled', 'carpool_withdrawn',
          'carpool_reminder', 'carpool_reschedule'
        )
        and post_id is null and comment_id is null and carpool_id is not null)
  );

create or replace function public.community_notification_count()
returns integer language sql stable security definer set search_path = '' as $$
  select count(*)::integer
  from public.community_notifications n
  left join public.community_posts p on p.id = n.post_id
  left join public.community_comments c on c.id = n.comment_id
  left join public.boat_carpools cp on cp.id = n.carpool_id
  where n.user_id = auth.uid() and n.read_at is null
    and (
      n.kind = 'lb_approved'
      or (
        n.kind in (
          'carpool_request', 'carpool_confirmed', 'carpool_declined', 'carpool_cancelled', 'carpool_withdrawn',
          'carpool_reminder', 'carpool_reschedule'
        )
        and cp.id is not null and cp.deleted_at is null
      )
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
      n.carpool_id, n.carpool_meta,
      coalesce(u.display_name, '釣友') as actor_name,
      c.body, n.created_at, (n.read_at is not null) as "read"
    from public.community_notifications n
    left join public.community_posts p on p.id = n.post_id
    left join public.community_comments c on c.id = n.comment_id
    left join public.boat_carpools cp on cp.id = n.carpool_id
    left join public.users u on u.id = n.actor_id
    where n.user_id = auth.uid()
      and (
        n.kind = 'lb_approved'
        or (
          n.kind in (
            'carpool_request', 'carpool_confirmed', 'carpool_declined', 'carpool_cancelled', 'carpool_withdrawn',
            'carpool_reminder', 'carpool_reschedule'
          )
          and cp.id is not null and cp.deleted_at is null
        )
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

-- 5. 更新 carpool_my_merchant_boats（加入收訂模板／集合點／認證到期日過濾）
create or replace function public.carpool_my_merchant_boats()
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', m.id,
    'name', m.name,
    'region', m.region,
    'pier', coalesce(nullif(btrim(m.departure_pier), ''), nullif(btrim(m.departure), ''), m.region),
    'price_from', m.price_from,
    'capacity', m.capacity,
    'whatsapp', m.whatsapp,
    'payment_template', coalesce(m.carpool_payment_template, ''),
    'meeting_note', coalesce(m.carpool_meeting_note, ''),
    'verified_until', m.carpool_verified_until
  ) order by m.name), '[]'::jsonb)
  from public.merchants m
  where m.type = 'boat' and m.is_active
    and (
      public.is_admin()
      or (
        m.owner_user_id = auth.uid()
        and (m.carpool_verified_until is null or m.carpool_verified_until > now())
      )
    );
$$;

-- 6. 更新 carpool_list（船家專用置頂 ＋ share_type ＋ deposit_paid_count ＋ 船家模板）
create or replace function public.carpool_list(
  p_kind text default null,
  p_region text default null,
  p_merchant_id uuid default null,
  p_mine boolean default false
)
returns jsonb language sql stable security definer set search_path = '' as $$
  with me as (
    select auth.uid() as uid, coalesce(public.is_admin(), false) as is_admin
  )
  select coalesce(jsonb_agg(item order by
    case when item.status = 'open' then 0 when item.status = 'full' then 1 else 2 end,
    case when item.kind = 'boat_direct' then 0 else 1 end,
    item.departure_at asc,
    item.created_at desc
  ), '[]'::jsonb)
  from (
    select
      cp.id,
      cp.kind,
      cp.share_type,
      cp.booking_mode,
      cp.trip_date,
      cp.time_range,
      cp.departure_at,
      cp.region,
      cp.pier,
      cp.method,
      cp.price_per_person,
      cp.price_note,
      cp.total_seats,
      cp.external_booked_seats,
      coalesce(bk.confirmed_seats, 0) as confirmed_seats,
      coalesce(bk.deposit_paid_seats, 0) as deposit_paid_seats,
      least(cp.total_seats, cp.external_booked_seats + coalesce(bk.confirmed_seats, 0)) as booked_seats,
      greatest(0, cp.total_seats - (cp.external_booked_seats + coalesce(bk.confirmed_seats, 0))) as remaining_seats,
      cp.notes,
      cp.status,
      cp.cancel_reason,
      cp.merchant_id,
      m.name as merchant_name,
      coalesce(m.carpool_payment_template, '') as merchant_payment_template,
      coalesce(m.carpool_meeting_note, '') as merchant_meeting_note,
      coalesce(u.display_name, '釣友') as host_name,
      u.avatar as host_avatar,
      (me.uid is not null and cp.host_id = me.uid) as is_host,
      (me.is_admin or (me.uid is not null and cp.host_id = me.uid)) as can_manage,
      case when me.is_admin or (me.uid is not null and cp.host_id = me.uid)
        then coalesce(bk.pending_count, 0) else 0 end as pending_count,
      case when mb.id is not null then jsonb_build_object(
        'id', mb.id,
        'seats', mb.seats,
        'status', mb.status,
        'deposit_paid', mb.deposit_paid,
        'note', mb.note,
        'created_at', mb.created_at
      ) else null end as my_booking,
      case
        when cp.departure_at < now() - interval '7 days' then null
        when cp.booking_mode = 'whatsapp_direct' then ct.whatsapp
        when me.uid is not null and (cp.host_id = me.uid or me.is_admin or mb.status = 'confirmed') then ct.whatsapp
        else null
      end as host_whatsapp,
      cp.created_at
    from public.boat_carpools cp
    cross join me
    left join public.users u on u.id = cp.host_id
    left join public.merchants m on m.id = cp.merchant_id
    left join public.boat_carpool_contacts ct on ct.carpool_id = cp.id
    left join lateral (
      select
        coalesce(sum(b.seats) filter (where b.status = 'confirmed'), 0)::integer as confirmed_seats,
        coalesce(sum(b.seats) filter (where b.status = 'confirmed' and b.deposit_paid), 0)::integer as deposit_paid_seats,
        count(*) filter (where b.status = 'pending')::integer as pending_count
      from public.boat_carpool_bookings b
      where b.carpool_id = cp.id
    ) bk on true
    left join lateral (
      select b.*
      from public.boat_carpool_bookings b
      where me.uid is not null and b.carpool_id = cp.id and b.applicant_id = me.uid
      order by case when b.status in ('confirmed', 'pending') then 0 else 1 end, b.created_at desc
      limit 1
    ) mb on true
    where cp.deleted_at is null
      and (me.uid is null or not public.carpool_is_blocked(me.uid, cp.host_id))
      and (p_kind is null or cp.kind = p_kind)
      and (p_region is null or cp.region = p_region)
      and (p_merchant_id is null or cp.merchant_id = p_merchant_id)
      and (
        case when coalesce(p_mine, false) then
          me.uid is not null
          and (cp.host_id = me.uid or mb.id is not null)
          and cp.departure_at >= now() - interval '14 days'
        else
          cp.status in ('open', 'full')
          and cp.departure_at >= now()
          and public.community_account_visible(cp.host_id)
        end
      )
    limit 60
  ) item;
$$;

-- 7. 更新 carpool_detail（加入 deposit_paid ＋ 船家收訂／集合模板）
create or replace function public.carpool_detail(p_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_me uuid := auth.uid();
  v_admin boolean := coalesce(public.is_admin(), false);
  v_cp public.boat_carpools%rowtype;
  v_can_manage boolean;
  v_confirmed integer;
  v_paid_seats integer;
  v_my_booking public.boat_carpool_bookings%rowtype;
  v_host_wa text;
  v_host_name text;
  v_host_avatar text;
  v_merchant_name text;
  v_pay_tpl text := '';
  v_meet_note text := '';
  v_bookings jsonb := '[]'::jsonb;
begin
  select * into v_cp from public.boat_carpools where id = p_id and deleted_at is null;
  if not found then return null; end if;
  if v_me is not null and not v_admin and public.carpool_is_blocked(v_me, v_cp.host_id) then
    return null;
  end if;

  v_can_manage := v_admin or (v_me is not null and v_cp.host_id = v_me);

  select
    coalesce(sum(seats) filter (where status = 'confirmed'), 0)::integer,
    coalesce(sum(seats) filter (where status = 'confirmed' and deposit_paid), 0)::integer
  into v_confirmed, v_paid_seats
  from public.boat_carpool_bookings where carpool_id = v_cp.id;

  if v_me is not null then
    select * into v_my_booking
    from public.boat_carpool_bookings
    where carpool_id = v_cp.id and applicant_id = v_me
    order by case when status in ('confirmed', 'pending') then 0 else 1 end, created_at desc
    limit 1;
  end if;

  select coalesce(display_name, '釣友'), avatar into v_host_name, v_host_avatar
  from public.users where id = v_cp.host_id;

  if v_cp.merchant_id is not null then
    select name, coalesce(carpool_payment_template, ''), coalesce(carpool_meeting_note, '')
    into v_merchant_name, v_pay_tpl, v_meet_note
    from public.merchants where id = v_cp.merchant_id;
  end if;

  if v_cp.departure_at >= now() - interval '7 days' then
    if v_cp.booking_mode = 'whatsapp_direct' or v_can_manage or v_my_booking.status = 'confirmed' then
      select whatsapp into v_host_wa from public.boat_carpool_contacts where carpool_id = v_cp.id;
    end if;
  end if;

  if v_can_manage then
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', b.id,
      'applicant_id', b.applicant_id,
      'applicant_name', coalesce(u.display_name, '釣友'),
      'applicant_avatar', u.avatar,
      'seats', b.seats,
      'note', b.note,
      'status', b.status,
      'deposit_paid', b.deposit_paid,
      'deposit_paid_at', b.deposit_paid_at,
      'created_at', b.created_at,
      'responded_at', b.responded_at,
      'whatsapp', case
        when b.status = 'confirmed' and v_cp.departure_at >= now() - interval '7 days' then b.applicant_whatsapp
        else null
      end
    ) order by
      case b.status when 'pending' then 0 when 'confirmed' then 1 when 'declined' then 2 else 3 end,
      b.created_at asc
    ), '[]'::jsonb)
    into v_bookings
    from public.boat_carpool_bookings b
    left join public.users u on u.id = b.applicant_id
    where b.carpool_id = v_cp.id;
  end if;

  return jsonb_build_object(
    'id', v_cp.id,
    'kind', v_cp.kind,
    'share_type', v_cp.share_type,
    'booking_mode', v_cp.booking_mode,
    'trip_date', v_cp.trip_date,
    'time_range', v_cp.time_range,
    'departure_at', v_cp.departure_at,
    'region', v_cp.region,
    'pier', v_cp.pier,
    'method', v_cp.method,
    'price_per_person', v_cp.price_per_person,
    'price_note', v_cp.price_note,
    'total_seats', v_cp.total_seats,
    'external_booked_seats', v_cp.external_booked_seats,
    'confirmed_seats', v_confirmed,
    'deposit_paid_seats', v_paid_seats,
    'booked_seats', least(v_cp.total_seats, v_cp.external_booked_seats + v_confirmed),
    'remaining_seats', greatest(0, v_cp.total_seats - (v_cp.external_booked_seats + v_confirmed)),
    'notes', v_cp.notes,
    'status', v_cp.status,
    'cancel_reason', v_cp.cancel_reason,
    'merchant_id', v_cp.merchant_id,
    'merchant_name', v_merchant_name,
    'merchant_payment_template', v_pay_tpl,
    'merchant_meeting_note', v_meet_note,
    'host_name', coalesce(v_host_name, '釣友'),
    'host_avatar', v_host_avatar,
    'is_host', (v_me is not null and v_cp.host_id = v_me),
    'can_manage', v_can_manage,
    'host_whatsapp', v_host_wa,
    'my_booking', case when v_my_booking.id is not null then jsonb_build_object(
      'id', v_my_booking.id,
      'seats', v_my_booking.seats,
      'status', v_my_booking.status,
      'deposit_paid', v_my_booking.deposit_paid,
      'note', v_my_booking.note,
      'created_at', v_my_booking.created_at
    ) else null end,
    'bookings', v_bookings
  );
end;
$$;

-- 8. 更新 carpool_create（支援 p_share_type、p_method 可空、檢查認證到期日）
drop function if exists public.carpool_create(text, date, text, text, text, text, integer, text, integer, integer, text, text, uuid, text);
create or replace function public.carpool_create(
  p_kind text,
  p_trip_date date,
  p_time_range text,
  p_region text,
  p_pier text,
  p_method text default '',
  p_price_per_person integer default 0,
  p_price_note text default '',
  p_total_seats integer default 6,
  p_external_booked_seats integer default 0,
  p_whatsapp text default '',
  p_notes text default '',
  p_merchant_id uuid default null,
  p_booking_mode text default 'in_app',
  p_share_type text default 'boat_join'
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_me uuid := auth.uid();
  v_admin boolean := coalesce(public.is_admin(), false);
  v_kind text := coalesce(nullif(btrim(p_kind), ''), 'angler_share');
  v_mode text := coalesce(nullif(btrim(p_booking_mode), ''), 'in_app');
  v_share_type text := case when p_share_type = 'charter_split' then 'charter_split' else 'boat_join' end;
  v_merchant public.merchants%rowtype;
  v_wa text;
  v_time_range text := btrim(coalesce(p_time_range, ''));
  v_region text := btrim(coalesce(p_region, ''));
  v_pier text := btrim(coalesce(p_pier, ''));
  v_method text := btrim(coalesce(p_method, ''));
  v_price_note text := btrim(coalesce(p_price_note, ''));
  v_notes text := btrim(coalesce(p_notes, ''));
  v_start_hm text;
  v_departure timestamptz;
  v_open_count integer;
  v_id uuid;
begin
  if v_me is null or not public.community_account_visible(v_me) then
    raise exception 'CARPOOL_AUTH_REQUIRED';
  end if;
  if v_kind not in ('boat_direct', 'angler_share') then
    raise exception 'CARPOOL_BAD_INPUT';
  end if;
  if v_mode not in ('in_app', 'whatsapp_direct') then
    raise exception 'CARPOOL_BAD_INPUT';
  end if;
  if v_mode = 'whatsapp_direct' and not (v_kind = 'boat_direct' and v_admin) then
    v_mode := 'in_app';
  end if;

  if v_kind = 'boat_direct' then
    v_share_type := 'boat_join';
    if p_merchant_id is not null then
      select * into v_merchant from public.merchants
      where id = p_merchant_id and type = 'boat' and is_active;
      if not found then raise exception 'CARPOOL_MERCHANT_NOT_FOUND'; end if;
      if not v_admin then
        if v_merchant.owner_user_id <> v_me or (v_merchant.carpool_verified_until is not null and v_merchant.carpool_verified_until <= now()) then
          raise exception 'CARPOOL_BOAT_PERMISSION';
        end if;
      end if;
    else
      select * into v_merchant from public.merchants
      where owner_user_id = v_me and type = 'boat' and is_active
        and (carpool_verified_until is null or carpool_verified_until > now())
      order by created_at asc limit 1;
      if found then
        p_merchant_id := v_merchant.id;
      elsif not v_admin then
        raise exception 'CARPOOL_BOAT_PERMISSION';
      end if;
    end if;
  else
    if p_merchant_id is not null then
      select * into v_merchant from public.merchants
      where id = p_merchant_id and type = 'boat' and is_active;
      if not found then p_merchant_id := null; end if;
    end if;
    if not v_admin then
      select count(*) into v_open_count
      from public.boat_carpools
      where host_id = v_me and kind = 'angler_share'
        and deleted_at is null and status in ('open', 'full')
        and departure_at >= now();
      if v_open_count >= 2 then
        raise exception 'CARPOOL_OPEN_LIMIT';
      end if;
    end if;
  end if;

  if p_trip_date is null or v_time_range = '' or v_region = '' or v_pier = '' then
    raise exception 'CARPOOL_BAD_INPUT';
  end if;
  if p_price_per_person is null or p_price_per_person < 0 or p_price_per_person > 50000 then
    raise exception 'CARPOOL_BAD_INPUT';
  end if;
  if p_total_seats is null or p_total_seats < 2 or p_total_seats > 30 then
    raise exception 'CARPOOL_BAD_SEATS';
  end if;
  if p_external_booked_seats is null or p_external_booked_seats < 0 or p_external_booked_seats >= p_total_seats then
    raise exception 'CARPOOL_BAD_SEATS';
  end if;

  v_start_hm := substring(v_time_range from '([0-2]?[0-9]:[0-5][0-9])');
  if v_start_hm is not null and split_part(v_start_hm, ':', 1)::integer <= 23 then
    v_departure := ((p_trip_date::text || ' ' || v_start_hm || ':00')::timestamp at time zone 'Asia/Hong_Kong');
  else
    v_departure := ((p_trip_date::text || ' 07:00:00')::timestamp at time zone 'Asia/Hong_Kong');
  end if;

  if v_departure < now() - interval '1 hour' or v_departure > now() + interval '90 days' then
    raise exception 'CARPOOL_BAD_DATE';
  end if;

  v_wa := public.carpool_normalize_whatsapp(
    coalesce(nullif(btrim(p_whatsapp), ''), v_merchant.whatsapp)
  );

  if not v_admin then
    if public.name_has_banned(v_pier || ' ' || v_method || ' ' || v_price_note || ' ' || v_notes) then
      raise exception 'COMMUNITY_BANNED_TEXT';
    end if;
  end if;

  insert into public.boat_carpools (
    host_id, merchant_id, kind, share_type, booking_mode, trip_date, time_range, departure_at,
    region, pier, method, price_per_person, price_note,
    total_seats, external_booked_seats, notes, status
  ) values (
    v_me, p_merchant_id, v_kind, v_share_type, v_mode, p_trip_date, left(v_time_range, 40), v_departure,
    left(v_region, 30), left(v_pier, 60), left(v_method, 40), p_price_per_person, left(v_price_note, 50),
    p_total_seats, p_external_booked_seats, left(v_notes, 200), 'open'
  ) returning id into v_id;

  insert into public.boat_carpool_contacts (carpool_id, whatsapp)
  values (v_id, v_wa);

  return v_id;
end;
$$;

-- 9. 新增 RPC：收訂金打剔切換（未收訂 ⇄ 💰 已收訂）
create or replace function public.carpool_toggle_deposit(
  p_booking_id uuid,
  p_paid boolean
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_me uuid := auth.uid();
  v_admin boolean := coalesce(public.is_admin(), false);
  v_bk public.boat_carpool_bookings%rowtype;
  v_cp public.boat_carpools%rowtype;
begin
  if v_me is null then raise exception 'CARPOOL_AUTH_REQUIRED'; end if;

  select * into v_bk from public.boat_carpool_bookings where id = p_booking_id for update;
  if not found or v_bk.status <> 'confirmed' then
    raise exception 'CARPOOL_BOOKING_NOT_FOUND';
  end if;

  select * into v_cp from public.boat_carpools where id = v_bk.carpool_id and deleted_at is null;
  if not found then raise exception 'CARPOOL_NOT_FOUND'; end if;
  if not v_admin and v_cp.host_id <> v_me then
    raise exception 'CARPOOL_FORBIDDEN';
  end if;

  update public.boat_carpool_bookings
  set deposit_paid = coalesce(p_paid, false),
      deposit_paid_at = case when coalesce(p_paid, false) then now() else null end,
      updated_at = now()
  where id = v_bk.id;

  return jsonb_build_object('id', v_bk.id, 'deposit_paid', coalesce(p_paid, false));
end;
$$;

-- 10. 新增 RPC：團長一鍵發送集合提醒／風浪改期通知俾全部已確認團員
create or replace function public.carpool_notify_confirmed(
  p_carpool_id uuid,
  p_kind text,
  p_message text default ''
)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  v_me uuid := auth.uid();
  v_admin boolean := coalesce(public.is_admin(), false);
  v_cp public.boat_carpools%rowtype;
  v_msg text := left(btrim(coalesce(p_message, '')), 80);
  v_meta text;
  v_count integer := 0;
begin
  if v_me is null then raise exception 'CARPOOL_AUTH_REQUIRED'; end if;
  if p_kind not in ('carpool_reminder', 'carpool_reschedule') then
    raise exception 'CARPOOL_BAD_INPUT';
  end if;

  select * into v_cp from public.boat_carpools where id = p_carpool_id and deleted_at is null;
  if not found then raise exception 'CARPOOL_NOT_FOUND'; end if;
  if not v_admin and v_cp.host_id <> v_me then raise exception 'CARPOOL_FORBIDDEN'; end if;
  if v_cp.status = 'cancelled' then raise exception 'CARPOOL_INVALID_STATE'; end if;

  if not v_admin and v_msg <> '' and public.name_has_banned(v_msg) then
    raise exception 'COMMUNITY_BANNED_TEXT';
  end if;

  v_meta := to_char(v_cp.trip_date, 'MM/DD') || ' ' || v_cp.pier ||
    case when v_msg <> '' then '：' || v_msg else '' end;

  insert into public.community_notifications (user_id, actor_id, kind, carpool_id, carpool_meta)
  select distinct b.applicant_id, v_me, p_kind, v_cp.id, v_meta
  from public.boat_carpool_bookings b
  where b.carpool_id = v_cp.id and b.status = 'confirmed';

  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- 11. 新增 RPC：船家儲存預設 FPS 收訂資料與集合點模板（填一次、以後零打字）
create or replace function public.carpool_save_captain_template(
  p_merchant_id uuid,
  p_payment_template text default '',
  p_meeting_note text default ''
)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  v_me uuid := auth.uid();
  v_admin boolean := coalesce(public.is_admin(), false);
  v_m public.merchants%rowtype;
  v_pay text := left(btrim(coalesce(p_payment_template, '')), 140);
  v_meet text := left(btrim(coalesce(p_meeting_note, '')), 140);
begin
  if v_me is null then raise exception 'CARPOOL_AUTH_REQUIRED'; end if;

  select * into v_m from public.merchants where id = p_merchant_id and type = 'boat' and is_active;
  if not found then raise exception 'CARPOOL_MERCHANT_NOT_FOUND'; end if;
  if not v_admin and v_m.owner_user_id <> v_me then
    raise exception 'CARPOOL_FORBIDDEN';
  end if;

  update public.merchants
  set carpool_payment_template = v_pay,
      carpool_meeting_note = v_meet,
      updated_at = now()
  where id = v_m.id;

  return true;
end;
$$;

-- 12. 新增 RPC：讀取自己上次發起嘅團（⚡ 3 秒照上次開新團）
create or replace function public.carpool_last_trip()
returns jsonb language sql stable security definer set search_path = '' as $$
  select to_jsonb(t) from (
    select
      cp.id, cp.kind, cp.share_type, cp.booking_mode, cp.merchant_id,
      m.name as merchant_name,
      cp.time_range, cp.region, cp.pier,
      cp.price_per_person, cp.price_note,
      cp.total_seats, cp.external_booked_seats, cp.notes,
      ct.whatsapp
    from public.boat_carpools cp
    left join public.merchants m on m.id = cp.merchant_id
    left join public.boat_carpool_contacts ct on ct.carpool_id = cp.id
    where cp.host_id = auth.uid() and cp.deleted_at is null
    order by cp.created_at desc
    limit 1
  ) t;
$$;

-- 權限收口
revoke all on function
  public.carpool_my_merchant_boats(),
  public.carpool_list(text, text, uuid, boolean),
  public.carpool_detail(uuid),
  public.carpool_create(text, date, text, text, text, text, integer, text, integer, integer, text, text, uuid, text, text),
  public.carpool_toggle_deposit(uuid, boolean),
  public.carpool_notify_confirmed(uuid, text, text),
  public.carpool_save_captain_template(uuid, text, text),
  public.carpool_last_trip()
from public, anon, authenticated;

grant execute on function
  public.carpool_list(text, text, uuid, boolean),
  public.carpool_detail(uuid)
to anon, authenticated;

grant execute on function
  public.carpool_my_merchant_boats(),
  public.carpool_create(text, date, text, text, text, text, integer, text, integer, integer, text, text, uuid, text, text),
  public.carpool_toggle_deposit(uuid, boolean),
  public.carpool_notify_confirmed(uuid, text, text),
  public.carpool_save_captain_template(uuid, text, text),
  public.carpool_last_trip()
to authenticated;

commit;
