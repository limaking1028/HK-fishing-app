-- 釣港：船家／用戶拼船（夾船）系統 v4 增量升級
-- ⚠️ 只可喺測試庫 qyijyrcbzalvqiautvjf 執行；正式庫 lucizjohiycxdynrkjus 未獲另一次批准前唔准套用。
-- 新增：
--   1. 認證船家專頁專屬入口 RPC：public.carpool_merchant_overview(p_merchant_id uuid)
--      （免費未認證船家回傳 is_verified=false，隱藏拼船區塊）
--   2. 釣友夾船留位狀態：boat_carpools.boat_booked_status（booked 已向船家訂位 / pending_confirm 湊夠人先訂船）
--   3. 船家檔期快速回覆：boat_carpools.captain_availability（unknown / available / full）
--   4. 釣友夾認證船家時即時通知船家（carpool_boat_inquiry），船家一撳回覆「有期鎖單 / 已滿提醒」通知團長（carpool_boat_status）

begin;

-- 1. boat_carpools 擴充欄位
alter table public.boat_carpools
  add column if not exists boat_booked_status text not null default 'booked',
  add column if not exists captain_availability text not null default 'unknown',
  add column if not exists captain_availability_note text not null default '',
  add column if not exists captain_availability_at timestamptz;

alter table public.boat_carpools
  drop constraint if exists boat_carpools_boat_booked_status_check;
alter table public.boat_carpools
  add constraint boat_carpools_boat_booked_status_check
  check (boat_booked_status in ('booked', 'pending_confirm'));

alter table public.boat_carpools
  drop constraint if exists boat_carpools_captain_availability_check;
alter table public.boat_carpools
  add constraint boat_carpools_captain_availability_check
  check (captain_availability in ('unknown', 'available', 'full'));

alter table public.boat_carpools
  drop constraint if exists boat_carpools_captain_availability_note_check;
alter table public.boat_carpools
  add constraint boat_carpools_captain_availability_note_check
  check (char_length(captain_availability_note) <= 100);

-- 2. community_notifications 擴充：船家收單查詢 / 船家檔期回覆
alter table public.community_notifications
  drop constraint if exists community_notifications_kind_check;
alter table public.community_notifications
  add constraint community_notifications_kind_check
  check (kind in (
    'like', 'comment', 'lb_like', 'lb_approved',
    'carpool_request', 'carpool_confirmed', 'carpool_declined', 'carpool_cancelled', 'carpool_withdrawn',
    'carpool_reminder', 'carpool_reschedule',
    'carpool_boat_inquiry', 'carpool_boat_status'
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
          'carpool_reminder', 'carpool_reschedule',
          'carpool_boat_inquiry', 'carpool_boat_status'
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
          'carpool_reminder', 'carpool_reschedule',
          'carpool_boat_inquiry', 'carpool_boat_status'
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
            'carpool_reminder', 'carpool_reschedule',
            'carpool_boat_inquiry', 'carpool_boat_status'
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

-- 3. 更新 carpool_list（回傳留位狀態、船家檔期回覆、船家專屬操作權；「我的」亦顯示夾緊自己條船嘅帖）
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
      cp.boat_booked_status,
      cp.captain_availability,
      cp.captain_availability_note,
      cp.captain_availability_at,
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
      (
        cp.kind = 'angler_share'
        and cp.merchant_id is not null
        and me.uid is not null
        and (
          me.is_admin
          or (m.owner_user_id = me.uid and (m.carpool_verified_until is null or m.carpool_verified_until > now()))
        )
      ) as is_target_captain,
      case
        when cp.kind = 'angler_share'
          and cp.merchant_id is not null
          and cp.departure_at >= now() - interval '7 days'
          and me.uid is not null
          and (
            me.is_admin
            or (m.owner_user_id = me.uid and (m.carpool_verified_until is null or m.carpool_verified_until > now()))
          )
        then ct.whatsapp
        else null
      end as inquiry_host_whatsapp,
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
          and (
            cp.host_id = me.uid
            or mb.id is not null
            or (
              cp.kind = 'angler_share'
              and m.owner_user_id = me.uid
              and (m.carpool_verified_until is null or m.carpool_verified_until > now())
            )
          )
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

-- 4. 更新 carpool_detail（加入 boat_booked_status ＋ captain_availability）
create or replace function public.carpool_detail(p_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_me uuid := auth.uid();
  v_admin boolean := coalesce(public.is_admin(), false);
  v_cp public.boat_carpools%rowtype;
  v_can_manage boolean;
  v_is_target_captain boolean := false;
  v_confirmed integer;
  v_paid_seats integer;
  v_my_booking public.boat_carpool_bookings%rowtype;
  v_host_wa text;
  v_host_name text;
  v_host_avatar text;
  v_merchant public.merchants%rowtype;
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
    select * into v_merchant from public.merchants where id = v_cp.merchant_id;
    if found then
      v_merchant_name := v_merchant.name;
      v_pay_tpl := coalesce(v_merchant.carpool_payment_template, '');
      v_meet_note := coalesce(v_merchant.carpool_meeting_note, '');
      v_is_target_captain := v_cp.kind = 'angler_share' and v_me is not null and (
        v_admin or (
          v_merchant.owner_user_id = v_me
          and (v_merchant.carpool_verified_until is null or v_merchant.carpool_verified_until > now())
        )
      );
    end if;
  end if;

  if v_cp.departure_at >= now() - interval '7 days' then
    if v_cp.booking_mode = 'whatsapp_direct' or v_can_manage or v_is_target_captain or v_my_booking.status = 'confirmed' then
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
    'boat_booked_status', v_cp.boat_booked_status,
    'captain_availability', v_cp.captain_availability,
    'captain_availability_note', v_cp.captain_availability_note,
    'captain_availability_at', v_cp.captain_availability_at,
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
    'is_target_captain', v_is_target_captain,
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

-- 5. 新增 RPC：船家詳情頁專用概覽（只對生效中認證船家開放拼船區塊，唔洩漏 owner_user_id）
create or replace function public.carpool_merchant_overview(p_merchant_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_merchant public.merchants%rowtype;
  v_verified boolean := false;
begin
  if p_merchant_id is null then
    return jsonb_build_object('is_verified', false, 'trips', '[]'::jsonb);
  end if;

  select * into v_merchant
  from public.merchants
  where id = p_merchant_id and type = 'boat' and is_active;

  if not found then
    return jsonb_build_object('is_verified', false, 'trips', '[]'::jsonb);
  end if;

  v_verified := v_merchant.owner_user_id is not null
    and (v_merchant.carpool_verified_until is null or v_merchant.carpool_verified_until > now());

  if not v_verified then
    return jsonb_build_object('is_verified', false, 'trips', '[]'::jsonb);
  end if;

  return jsonb_build_object(
    'is_verified', true,
    'verified_until', v_merchant.carpool_verified_until,
    'trips', public.carpool_list(null, null, p_merchant_id, false)
  );
end;
$$;

-- 6. 更新 carpool_create（支援 p_boat_booked_status、限制關聯認證船家、發帖即時通知該認證船家）
drop function if exists public.carpool_create(text, date, text, text, text, text, integer, text, integer, integer, text, text, uuid, text, text);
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
  p_share_type text default 'boat_join',
  p_boat_booked_status text default 'booked'
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_me uuid := auth.uid();
  v_admin boolean := coalesce(public.is_admin(), false);
  v_kind text := coalesce(nullif(btrim(p_kind), ''), 'angler_share');
  v_mode text := coalesce(nullif(btrim(p_booking_mode), ''), 'in_app');
  v_share_type text := case when p_share_type = 'charter_split' then 'charter_split' else 'boat_join' end;
  v_booked_status text := case when p_boat_booked_status = 'pending_confirm' then 'pending_confirm' else 'booked' end;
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
  v_meta text;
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
    v_booked_status := 'booked';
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
    -- 釣友夾船只可關聯「生效中嘅認證船家」
    if p_merchant_id is not null then
      select * into v_merchant from public.merchants
      where id = p_merchant_id and type = 'boat' and is_active
        and owner_user_id is not null
        and (carpool_verified_until is null or carpool_verified_until > now());
      if not found then
        p_merchant_id := null;
        v_merchant := null;
      end if;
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
    host_id, merchant_id, kind, share_type, boat_booked_status, booking_mode, trip_date, time_range, departure_at,
    region, pier, method, price_per_person, price_note,
    total_seats, external_booked_seats, notes, status
  ) values (
    v_me, p_merchant_id, v_kind, v_share_type, v_booked_status, v_mode, p_trip_date, left(v_time_range, 40), v_departure,
    left(v_region, 30), left(v_pier, 60), left(v_method, 40), p_price_per_person, left(v_price_note, 50),
    p_total_seats, p_external_booked_seats, left(v_notes, 200), 'open'
  ) returning id into v_id;

  insert into public.boat_carpool_contacts (carpool_id, whatsapp)
  values (v_id, v_wa);

  -- 釣友喺認證船家專頁發起夾船 → 即時通知船家確認檔期（管理員自測時亦發送方便驗收）
  if v_kind = 'angler_share' and p_merchant_id is not null and v_merchant.owner_user_id is not null
     and (v_merchant.owner_user_id <> v_me or v_admin) then
    v_meta := to_char(p_trip_date, 'MM/DD') || ' ' || left(v_pier, 24)
      || '（目標 ' || p_total_seats || ' 位 · '
      || case when v_booked_status = 'booked' then '報稱已訂位' else '湊夠人訂船' end || '）';
    insert into public.community_notifications (user_id, actor_id, kind, carpool_id, carpool_meta)
    values (v_merchant.owner_user_id, v_me, 'carpool_boat_inquiry', v_id, v_meta);
  end if;

  return v_id;
end;
$$;

-- 7. 新增 RPC：認證船家一撳回覆檔期（available 有期鎖單 / full 當日已滿提醒改期）
create or replace function public.carpool_captain_respond_inquiry(
  p_carpool_id uuid,
  p_availability text,
  p_note text default ''
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_me uuid := auth.uid();
  v_admin boolean := coalesce(public.is_admin(), false);
  v_cp public.boat_carpools%rowtype;
  v_merchant public.merchants%rowtype;
  v_avail text := btrim(coalesce(p_availability, ''));
  v_note text := left(btrim(coalesce(p_note, '')), 100);
  v_host_wa text;
  v_meta text;
begin
  if v_me is null then raise exception 'CARPOOL_AUTH_REQUIRED'; end if;
  if v_avail not in ('available', 'full') then raise exception 'CARPOOL_BAD_INPUT'; end if;

  select * into v_cp from public.boat_carpools
  where id = p_carpool_id and deleted_at is null
  for update;
  if not found or v_cp.kind <> 'angler_share' or v_cp.merchant_id is null or v_cp.status = 'cancelled' then
    raise exception 'CARPOOL_NOT_FOUND';
  end if;

  select * into v_merchant from public.merchants
  where id = v_cp.merchant_id and type = 'boat' and is_active;
  if not found then raise exception 'CARPOOL_MERCHANT_NOT_FOUND'; end if;

  if not v_admin then
    if v_merchant.owner_user_id <> v_me or (v_merchant.carpool_verified_until is not null and v_merchant.carpool_verified_until <= now()) then
      raise exception 'CARPOOL_BOAT_PERMISSION';
    end if;
  end if;

  update public.boat_carpools
  set captain_availability = v_avail,
      captain_availability_note = v_note,
      captain_availability_at = now(),
      updated_at = now()
  where id = v_cp.id;

  v_meta := v_merchant.name || '（' || to_char(v_cp.trip_date, 'MM/DD') || '）：'
    || case when v_avail = 'available' then '當日有期，可聯絡船家確認留位' else '當日已滿／暫未有船，建議改期' end;

  if v_cp.host_id <> v_me or v_admin then
    insert into public.community_notifications (user_id, actor_id, kind, carpool_id, carpool_meta)
    values (v_cp.host_id, v_me, 'carpool_boat_status', v_cp.id, v_meta);
  end if;

  if v_avail = 'available' and v_cp.departure_at >= now() - interval '7 days' then
    select whatsapp into v_host_wa from public.boat_carpool_contacts where carpool_id = v_cp.id;
  end if;

  return jsonb_build_object(
    'availability', v_avail,
    'merchant_name', v_merchant.name,
    'host_whatsapp', v_host_wa
  );
end;
$$;

-- 權限設定
revoke all on function public.carpool_merchant_overview(uuid) from public, anon, authenticated;
grant execute on function public.carpool_merchant_overview(uuid) to anon, authenticated;

revoke all on function public.carpool_list(text, text, uuid, boolean) from public, anon, authenticated;
grant execute on function public.carpool_list(text, text, uuid, boolean) to anon, authenticated;

revoke all on function public.carpool_detail(uuid) from public, anon, authenticated;
grant execute on function public.carpool_detail(uuid) to anon, authenticated;

revoke all on function public.carpool_create(text, date, text, text, text, text, integer, text, integer, integer, text, text, uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.carpool_create(text, date, text, text, text, text, integer, text, integer, integer, text, text, uuid, text, text, text) to authenticated;

revoke all on function public.carpool_captain_respond_inquiry(uuid, text, text) from public, anon, authenticated;
grant execute on function public.carpool_captain_respond_inquiry(uuid, text, text) to authenticated;

commit;
