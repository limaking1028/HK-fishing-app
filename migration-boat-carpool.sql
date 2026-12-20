-- 釣港：船家／用戶拼船（夾船）系統 v1（MVP）
-- 只可由主人批准後喺測試庫 qyijyrcbzalvqiautvjf 執行。
-- 正式庫 lucizjohiycxdynrkjus 未獲另一次批准前唔准套用。
-- 依賴：migration-merchants-v1.sql、migration-v112-admin.sql、migration-v185-report-block.sql、
--       migration-community-v1.sql、migration-community-v2-limits-and-lb-notify.sql。

begin;

-- ============================================================
-- 1. 船家帳號綁定（由管理員喺後台綁定，授權開「船家直開」團）
-- ============================================================
alter table public.merchants
  add column if not exists owner_user_id uuid references auth.users(id) on delete set null,
  add column if not exists price_from integer check (price_from >= 0),
  add column if not exists departure_pier text,
  add column if not exists capacity integer check (capacity > 0);

create index if not exists merchants_owner_user_idx
  on public.merchants (owner_user_id) where owner_user_id is not null and type = 'boat' and is_active;

-- ============================================================
-- 2. 拼船團主表
-- ============================================================
create table if not exists public.boat_carpools (
  id uuid primary key default gen_random_uuid(),
  host_id uuid not null references auth.users(id) on delete cascade,
  merchant_id uuid references public.merchants(id) on delete set null,
  kind text not null check (kind in ('boat_direct', 'angler_share')),
  booking_mode text not null default 'in_app' check (booking_mode in ('in_app', 'whatsapp_direct')),
  trip_date date not null,
  time_range text not null check (char_length(btrim(time_range)) between 1 and 40),
  departure_at timestamptz not null,
  region text not null check (char_length(btrim(region)) between 1 and 30),
  pier text not null check (char_length(btrim(pier)) between 1 and 60),
  method text not null check (char_length(btrim(method)) between 1 and 40),
  price_per_person integer not null check (price_per_person between 0 and 50000),
  price_note text not null default '' check (char_length(price_note) <= 50),
  total_seats integer not null check (total_seats between 2 and 30),
  external_booked_seats integer not null default 1 check (external_booked_seats >= 0),
  notes text not null default '' check (char_length(notes) <= 200),
  status text not null default 'open' check (status in ('open', 'full', 'cancelled')),
  cancel_reason text not null default '' check (char_length(cancel_reason) <= 120),
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (external_booked_seats <= total_seats)
);

create index if not exists boat_carpools_active_idx
  on public.boat_carpools (departure_at asc, created_at desc)
  where deleted_at is null and status in ('open', 'full');

create index if not exists boat_carpools_host_idx
  on public.boat_carpools (host_id, created_at desc)
  where deleted_at is null;

create index if not exists boat_carpools_merchant_idx
  on public.boat_carpools (merchant_id, departure_at asc)
  where merchant_id is not null and deleted_at is null and status in ('open', 'full');

-- ============================================================
-- 3. 聯絡方式獨立私密表（嚴格禁直接查詢，只限 RPC 於確認後回傳）
-- ============================================================
create table if not exists public.boat_carpool_contacts (
  carpool_id uuid primary key references public.boat_carpools(id) on delete cascade,
  whatsapp text not null check (whatsapp ~ '^[0-9]{8,15}$'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ============================================================
-- 4. 拼船報名表（嚴格禁直接查詢，保護申請人 WhatsApp）
-- ============================================================
create table if not exists public.boat_carpool_bookings (
  id uuid primary key default gen_random_uuid(),
  carpool_id uuid not null references public.boat_carpools(id) on delete cascade,
  applicant_id uuid not null references auth.users(id) on delete cascade,
  seats integer not null check (seats between 1 and 4),
  applicant_whatsapp text not null check (applicant_whatsapp ~ '^[0-9]{8,15}$'),
  note text not null default '' check (char_length(note) <= 80),
  status text not null default 'pending' check (status in ('pending', 'confirmed', 'declined', 'cancelled')),
  responded_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists boat_carpool_bookings_active_once
  on public.boat_carpool_bookings (carpool_id, applicant_id)
  where status in ('pending', 'confirmed');

create index if not exists boat_carpool_bookings_carpool_idx
  on public.boat_carpool_bookings (carpool_id, status, created_at asc);

create index if not exists boat_carpool_bookings_applicant_idx
  on public.boat_carpool_bookings (applicant_id, created_at desc);

-- ============================================================
-- 5. 拼船檢舉表（Apple UGC Guideline 1.2 合規 + 防騙管理）
-- ============================================================
create table if not exists public.boat_carpool_reports (
  id uuid primary key default gen_random_uuid(),
  carpool_id uuid not null references public.boat_carpools(id) on delete cascade,
  reporter_id uuid not null references auth.users(id) on delete cascade,
  reason text not null check (reason in ('scam', 'spam', 'unlicensed', 'offensive', 'other')),
  detail text not null default '' check (char_length(detail) <= 200),
  status text not null default 'open' check (status in ('open', 'resolved', 'dismissed')),
  admin_note text not null default '' check (char_length(admin_note) <= 200),
  handled_at timestamptz,
  created_at timestamptz not null default now()
);

create unique index if not exists boat_carpool_reports_once
  on public.boat_carpool_reports (carpool_id, reporter_id);

-- 鎖死四張表 RLS：所有讀寫經 SECURITY DEFINER RPC 嚴格檢查權限
alter table public.boat_carpools enable row level security;
alter table public.boat_carpool_contacts enable row level security;
alter table public.boat_carpool_bookings enable row level security;
alter table public.boat_carpool_reports enable row level security;

revoke all on table public.boat_carpools, public.boat_carpool_contacts,
  public.boat_carpool_bookings, public.boat_carpool_reports from public, anon, authenticated;

-- ============================================================
-- 6. 擴展 community_notifications 支援拼船全域鈴鐺通知
-- ============================================================
alter table public.community_notifications
  alter column post_id drop not null;

alter table public.community_notifications
  add column if not exists lb_board text,
  add column if not exists lb_target uuid,
  add column if not exists lb_meta text,
  add column if not exists carpool_id uuid references public.boat_carpools(id) on delete cascade,
  add column if not exists carpool_meta text;

alter table public.community_notifications
  drop constraint if exists community_notifications_kind_check;
alter table public.community_notifications
  add constraint community_notifications_kind_check
  check (kind in (
    'like', 'comment', 'lb_like', 'lb_approved',
    'carpool_request', 'carpool_confirmed', 'carpool_declined', 'carpool_cancelled', 'carpool_withdrawn'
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
    or (kind in ('carpool_request', 'carpool_confirmed', 'carpool_declined', 'carpool_cancelled', 'carpool_withdrawn')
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
        n.kind in ('carpool_request', 'carpool_confirmed', 'carpool_declined', 'carpool_cancelled', 'carpool_withdrawn')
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
          n.kind in ('carpool_request', 'carpool_confirmed', 'carpool_declined', 'carpool_cancelled', 'carpool_withdrawn')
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

-- ============================================================
-- 7. 內部輔助函數
-- ============================================================
create or replace function public.carpool_normalize_whatsapp(p_raw text)
returns text language plpgsql immutable set search_path = '' as $$
declare
  v_digits text := regexp_replace(coalesce(p_raw, ''), '[^0-9]', '', 'g');
begin
  if length(v_digits) = 8 then
    v_digits := '852' || v_digits;
  end if;
  if v_digits !~ '^[0-9]{8,15}$' then
    raise exception 'CARPOOL_BAD_WHATSAPP';
  end if;
  return v_digits;
end;
$$;
revoke all on function public.carpool_normalize_whatsapp(text) from public, anon, authenticated;

create or replace function public.carpool_is_blocked(p_a uuid, p_b uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select p_a is not null and p_b is not null and exists (
    select 1 from public.user_blocks ub
    where (ub.blocker_id = p_a and ub.blocked_id = p_b)
       or (ub.blocker_id = p_b and ub.blocked_id = p_a)
  );
$$;
revoke all on function public.carpool_is_blocked(uuid, uuid) from public, anon, authenticated;

create or replace function public.carpool_sync_status(p_carpool_id uuid)
returns text language plpgsql security definer set search_path = '' as $$
declare
  v_cp public.boat_carpools%rowtype;
  v_confirmed integer;
  v_next text;
begin
  select * into v_cp from public.boat_carpools where id = p_carpool_id for update;
  if not found or v_cp.status = 'cancelled' or v_cp.deleted_at is not null then
    return coalesce(v_cp.status, 'cancelled');
  end if;

  select coalesce(sum(seats), 0) into v_confirmed
  from public.boat_carpool_bookings
  where carpool_id = p_carpool_id and status = 'confirmed';

  v_next := case when (v_cp.external_booked_seats + v_confirmed) >= v_cp.total_seats then 'full' else 'open' end;
  if v_next is distinct from v_cp.status then
    update public.boat_carpools set status = v_next, updated_at = now() where id = p_carpool_id;
  end if;
  return v_next;
end;
$$;
revoke all on function public.carpool_sync_status(uuid) from public, anon, authenticated;

-- ============================================================
-- 8. 公開與登入 RPC
-- ============================================================

-- 8.1 查詢目前用戶可「船家直開」嘅船家列表（已綁定船家或管理員）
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
    'methods', coalesce(m.methods, '{}')
  ) order by m.name), '[]'::jsonb)
  from public.merchants m
  where m.type = 'boat' and m.is_active
    and (public.is_admin() or m.owner_user_id = auth.uid());
$$;

-- 8.2 取得拼船列表（支援 anon 喺船家頁查看，但絕唔外洩非確認團長電話）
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
    item.departure_at asc,
    item.created_at desc
  ), '[]'::jsonb)
  from (
    select
      cp.id,
      cp.kind,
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
      least(cp.total_seats, cp.external_booked_seats + coalesce(bk.confirmed_seats, 0)) as booked_seats,
      greatest(0, cp.total_seats - (cp.external_booked_seats + coalesce(bk.confirmed_seats, 0))) as remaining_seats,
      cp.notes,
      cp.status,
      cp.cancel_reason,
      cp.merchant_id,
      m.name as merchant_name,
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

-- 8.3 取得單一拼船詳情（團長／管理員可睇報名清單；申請人電話僅於確認後顯示）
create or replace function public.carpool_detail(p_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_me uuid := auth.uid();
  v_admin boolean := coalesce(public.is_admin(), false);
  v_cp public.boat_carpools%rowtype;
  v_can_manage boolean;
  v_confirmed integer;
  v_my_booking public.boat_carpool_bookings%rowtype;
  v_host_wa text;
  v_host_name text;
  v_host_avatar text;
  v_merchant_name text;
  v_bookings jsonb := '[]'::jsonb;
begin
  select * into v_cp from public.boat_carpools where id = p_id and deleted_at is null;
  if not found then return null; end if;
  if v_me is not null and not v_admin and public.carpool_is_blocked(v_me, v_cp.host_id) then
    return null;
  end if;

  v_can_manage := v_admin or (v_me is not null and v_cp.host_id = v_me);

  select coalesce(sum(seats), 0)::integer into v_confirmed
  from public.boat_carpool_bookings where carpool_id = v_cp.id and status = 'confirmed';

  if v_me is not null then
    select * into v_my_booking
    from public.boat_carpool_bookings
    where carpool_id = v_cp.id and applicant_id = v_me
    order by case when status in ('confirmed', 'pending') then 0 else 1 end, created_at desc
    limit 1;
  end if;

  select coalesce(u.display_name, '釣友'), u.avatar into v_host_name, v_host_avatar
  from public.users u where u.id = v_cp.host_id;

  if v_cp.merchant_id is not null then
    select m.name into v_merchant_name from public.merchants m where m.id = v_cp.merchant_id;
  end if;

  if v_cp.departure_at >= now() - interval '7 days'
     and (v_cp.booking_mode = 'whatsapp_direct' or v_can_manage or v_my_booking.status = 'confirmed') then
    select ct.whatsapp into v_host_wa from public.boat_carpool_contacts ct where ct.carpool_id = v_cp.id;
  end if;

  if v_can_manage then
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', b.id,
      'applicant_name', coalesce(u.display_name, '釣友'),
      'applicant_avatar', u.avatar,
      'seats', b.seats,
      'note', b.note,
      'status', b.status,
      'whatsapp', case
        when b.status = 'confirmed' and v_cp.departure_at >= now() - interval '7 days' then b.applicant_whatsapp
        else null
      end,
      'created_at', b.created_at,
      'responded_at', b.responded_at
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
    'booked_seats', least(v_cp.total_seats, v_cp.external_booked_seats + v_confirmed),
    'remaining_seats', greatest(0, v_cp.total_seats - (v_cp.external_booked_seats + v_confirmed)),
    'notes', v_cp.notes,
    'status', v_cp.status,
    'cancel_reason', v_cp.cancel_reason,
    'merchant_id', v_cp.merchant_id,
    'merchant_name', v_merchant_name,
    'host_name', v_host_name,
    'host_avatar', v_host_avatar,
    'is_host', (v_me is not null and v_cp.host_id = v_me),
    'can_manage', v_can_manage,
    'host_whatsapp', v_host_wa,
    'my_booking', case when v_my_booking.id is not null then jsonb_build_object(
      'id', v_my_booking.id,
      'seats', v_my_booking.seats,
      'status', v_my_booking.status,
      'note', v_my_booking.note,
      'created_at', v_my_booking.created_at
    ) else null end,
    'bookings', v_bookings
  );
end;
$$;

-- 8.4 建立拼船團（船家直開僅限管理員或已綁定船家；普通用戶最多同時開 2 個未出發團）
create or replace function public.carpool_create(
  p_kind text,
  p_trip_date date,
  p_time_range text,
  p_region text,
  p_pier text,
  p_method text,
  p_price_per_person integer,
  p_price_note text,
  p_total_seats integer,
  p_external_booked_seats integer,
  p_whatsapp text,
  p_notes text default '',
  p_merchant_id uuid default null,
  p_booking_mode text default 'in_app'
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_me uuid := auth.uid();
  v_admin boolean := coalesce(public.is_admin(), false);
  v_kind text := coalesce(nullif(btrim(p_kind), ''), 'angler_share');
  v_mode text := coalesce(nullif(btrim(p_booking_mode), ''), 'in_app');
  v_time_range text := btrim(coalesce(p_time_range, ''));
  v_region text := btrim(coalesce(p_region, ''));
  v_pier text := btrim(coalesce(p_pier, ''));
  v_method text := btrim(coalesce(p_method, ''));
  v_price_note text := btrim(coalesce(p_price_note, ''));
  v_notes text := btrim(coalesce(p_notes, ''));
  v_start_hm text;
  v_departure timestamptz;
  v_wa text;
  v_merchant public.merchants%rowtype;
  v_active_count integer;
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

  if v_kind = 'boat_direct' then
    if p_merchant_id is not null then
      select * into v_merchant from public.merchants
      where id = p_merchant_id and type = 'boat' and is_active;
      if not found then raise exception 'CARPOOL_MERCHANT_NOT_FOUND'; end if;
      if not v_admin and v_merchant.owner_user_id is distinct from v_me then
        raise exception 'CARPOOL_BOAT_PERMISSION';
      end if;
    elsif not v_admin then
      select * into v_merchant from public.merchants
      where owner_user_id = v_me and type = 'boat' and is_active
      limit 1;
      if not found then raise exception 'CARPOOL_BOAT_PERMISSION'; end if;
      p_merchant_id := v_merchant.id;
    end if;
  else
    v_mode := 'in_app';
    if p_merchant_id is not null then
      select * into v_merchant from public.merchants
      where id = p_merchant_id and type = 'boat' and is_active;
      if not found then p_merchant_id := null; end if;
    end if;
  end if;

  if not v_admin and v_kind = 'angler_share' then
    select count(*) into v_active_count
    from public.boat_carpools
    where host_id = v_me and kind = 'angler_share'
      and deleted_at is null and status in ('open', 'full')
      and departure_at >= now();
    if v_active_count >= 2 then
      raise exception 'CARPOOL_OPEN_LIMIT';
    end if;
  end if;

  if p_trip_date is null or v_time_range = '' or v_region = '' or v_pier = '' or v_method = '' then
    raise exception 'CARPOOL_BAD_INPUT';
  end if;

  if p_price_per_person is null or p_price_per_person < 0 or p_price_per_person > 50000
     or p_total_seats is null or p_total_seats < 2 or p_total_seats > 30
     or p_external_booked_seats is null or p_external_booked_seats < 0 or p_external_booked_seats >= p_total_seats then
    raise exception 'CARPOOL_BAD_SEATS';
  end if;

  v_start_hm := coalesce((regexp_match(v_time_range, '([0-2]?[0-9]:[0-5][0-9])'))[1], '07:00');
  if length(v_start_hm) = 4 then v_start_hm := '0' || v_start_hm; end if;
  begin
    v_departure := ((p_trip_date::text || ' ' || v_start_hm || ':00')::timestamp at time zone 'Asia/Hong_Kong');
  exception when others then
    v_departure := ((p_trip_date::text || ' 07:00:00')::timestamp at time zone 'Asia/Hong_Kong');
  end;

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
    host_id, merchant_id, kind, booking_mode, trip_date, time_range, departure_at,
    region, pier, method, price_per_person, price_note,
    total_seats, external_booked_seats, notes, status
  ) values (
    v_me, p_merchant_id, v_kind, v_mode, p_trip_date, left(v_time_range, 40), v_departure,
    left(v_region, 30), left(v_pier, 60), left(v_method, 40), p_price_per_person, left(v_price_note, 50),
    p_total_seats, p_external_booked_seats, left(v_notes, 200), 'open'
  ) returning id into v_id;

  insert into public.boat_carpool_contacts (carpool_id, whatsapp)
  values (v_id, v_wa);

  return v_id;
end;
$$;

-- 8.5 散客申請加入（預設 1–2 位，最多唔超過剩餘位數）
create or replace function public.carpool_apply(
  p_carpool_id uuid,
  p_seats integer,
  p_whatsapp text,
  p_note text default ''
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_me uuid := auth.uid();
  v_cp public.boat_carpools%rowtype;
  v_confirmed integer;
  v_remaining integer;
  v_pending_mine integer;
  v_wa text;
  v_note text := left(btrim(coalesce(p_note, '')), 80);
  v_meta text;
  v_booking_id uuid;
begin
  if v_me is null or not public.community_account_visible(v_me) then
    raise exception 'CARPOOL_AUTH_REQUIRED';
  end if;

  select * into v_cp from public.boat_carpools where id = p_carpool_id and deleted_at is null for update;
  if not found or v_cp.status <> 'open' or v_cp.departure_at < now() then
    raise exception 'CARPOOL_NOT_OPEN';
  end if;
  if v_cp.booking_mode <> 'in_app' then
    raise exception 'CARPOOL_WHATSAPP_ONLY';
  end if;
  if v_cp.host_id = v_me then
    raise exception 'CARPOOL_SELF_JOIN';
  end if;
  if public.carpool_is_blocked(v_me, v_cp.host_id) then
    raise exception 'CARPOOL_UNAVAILABLE';
  end if;

  if p_seats is null or p_seats < 1 or p_seats > 4 then
    raise exception 'CARPOOL_BAD_SEATS';
  end if;

  select coalesce(sum(seats), 0)::integer into v_confirmed
  from public.boat_carpool_bookings where carpool_id = v_cp.id and status = 'confirmed';
  v_remaining := v_cp.total_seats - (v_cp.external_booked_seats + v_confirmed);
  if p_seats > v_remaining then
    raise exception 'CARPOOL_NOT_ENOUGH_SEATS';
  end if;

  if exists (
    select 1 from public.boat_carpool_bookings
    where carpool_id = v_cp.id and applicant_id = v_me and status in ('pending', 'confirmed')
  ) then
    raise exception 'CARPOOL_ALREADY_APPLIED';
  end if;

  if not coalesce(public.is_admin(), false) then
    select count(*) into v_pending_mine
    from public.boat_carpool_bookings b
    join public.boat_carpools c on c.id = b.carpool_id
    where b.applicant_id = v_me and b.status = 'pending'
      and c.deleted_at is null and c.departure_at >= now();
    if v_pending_mine >= 3 then
      raise exception 'CARPOOL_PENDING_LIMIT';
    end if;
    if v_note <> '' and public.name_has_banned(v_note) then
      raise exception 'COMMUNITY_BANNED_TEXT';
    end if;
  end if;

  v_wa := public.carpool_normalize_whatsapp(p_whatsapp);

  insert into public.boat_carpool_bookings (carpool_id, applicant_id, seats, applicant_whatsapp, note, status)
  values (v_cp.id, v_me, p_seats, v_wa, v_note, 'pending')
  returning id into v_booking_id;

  v_meta := to_char(v_cp.trip_date, 'MM/DD') || ' ' || v_cp.pier || '（' || p_seats || ' 位）';
  insert into public.community_notifications (user_id, actor_id, kind, carpool_id, carpool_meta)
  values (v_cp.host_id, v_me, 'carpool_request', v_cp.id, v_meta);

  return v_booking_id;
end;
$$;

-- 8.6 團長／船家回應報名（confirm / decline / remove），原子鎖防超賣
create or replace function public.carpool_respond(
  p_booking_id uuid,
  p_action text
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_me uuid := auth.uid();
  v_admin boolean := coalesce(public.is_admin(), false);
  v_bk public.boat_carpool_bookings%rowtype;
  v_cp public.boat_carpools%rowtype;
  v_confirmed integer;
  v_remaining integer;
  v_meta text;
  v_next_status text;
begin
  if v_me is null then raise exception 'CARPOOL_AUTH_REQUIRED'; end if;

  select * into v_bk from public.boat_carpool_bookings where id = p_booking_id for update;
  if not found then raise exception 'CARPOOL_BOOKING_NOT_FOUND'; end if;

  select * into v_cp from public.boat_carpools where id = v_bk.carpool_id and deleted_at is null for update;
  if not found then raise exception 'CARPOOL_NOT_FOUND'; end if;

  if not v_admin and v_cp.host_id <> v_me then
    raise exception 'CARPOOL_FORBIDDEN';
  end if;

  v_meta := to_char(v_cp.trip_date, 'MM/DD') || ' ' || v_cp.pier;

  if p_action = 'confirm' then
    if v_cp.status = 'cancelled' or v_cp.departure_at < now() then
      raise exception 'CARPOOL_NOT_OPEN';
    end if;
    if v_bk.status <> 'pending' then
      raise exception 'CARPOOL_INVALID_STATE';
    end if;

    select coalesce(sum(seats), 0)::integer into v_confirmed
    from public.boat_carpool_bookings where carpool_id = v_cp.id and status = 'confirmed';
    v_remaining := v_cp.total_seats - (v_cp.external_booked_seats + v_confirmed);
    if v_bk.seats > v_remaining then
      raise exception 'CARPOOL_NOT_ENOUGH_SEATS';
    end if;

    update public.boat_carpool_bookings
    set status = 'confirmed', responded_at = now(), updated_at = now()
    where id = v_bk.id;

    v_next_status := public.carpool_sync_status(v_cp.id);

    insert into public.community_notifications (user_id, actor_id, kind, carpool_id, carpool_meta)
    values (v_bk.applicant_id, v_me, 'carpool_confirmed', v_cp.id, v_meta);

    return jsonb_build_object('status', 'confirmed', 'carpool_status', v_next_status);

  elsif p_action = 'decline' then
    if v_bk.status <> 'pending' then
      raise exception 'CARPOOL_INVALID_STATE';
    end if;

    update public.boat_carpool_bookings
    set status = 'declined', responded_at = now(), updated_at = now()
    where id = v_bk.id;

    insert into public.community_notifications (user_id, actor_id, kind, carpool_id, carpool_meta)
    values (v_bk.applicant_id, v_me, 'carpool_declined', v_cp.id, v_meta);

    return jsonb_build_object('status', 'declined', 'carpool_status', v_cp.status);

  elsif p_action = 'remove' then
    if v_bk.status <> 'confirmed' then
      raise exception 'CARPOOL_INVALID_STATE';
    end if;

    update public.boat_carpool_bookings
    set status = 'cancelled', responded_at = now(), updated_at = now()
    where id = v_bk.id;

    v_next_status := public.carpool_sync_status(v_cp.id);

    insert into public.community_notifications (user_id, actor_id, kind, carpool_id, carpool_meta)
    values (v_bk.applicant_id, v_me, 'carpool_cancelled', v_cp.id, v_meta || '（團長已調整名單）');

    return jsonb_build_object('status', 'cancelled', 'carpool_status', v_next_status);
  else
    raise exception 'CARPOOL_BAD_INPUT';
  end if;
end;
$$;

-- 8.7 申請人撤回申請／退出（已確認退出自動釋放位數＋通知團長）
create or replace function public.carpool_withdraw(p_booking_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_me uuid := auth.uid();
  v_bk public.boat_carpool_bookings%rowtype;
  v_cp public.boat_carpools%rowtype;
  v_was_confirmed boolean;
  v_meta text;
  v_next_status text;
begin
  if v_me is null then raise exception 'CARPOOL_AUTH_REQUIRED'; end if;

  select * into v_bk from public.boat_carpool_bookings where id = p_booking_id for update;
  if not found or v_bk.applicant_id <> v_me then
    raise exception 'CARPOOL_BOOKING_NOT_FOUND';
  end if;
  if v_bk.status not in ('pending', 'confirmed') then
    raise exception 'CARPOOL_INVALID_STATE';
  end if;

  select * into v_cp from public.boat_carpools where id = v_bk.carpool_id for update;
  v_was_confirmed := (v_bk.status = 'confirmed');

  update public.boat_carpool_bookings
  set status = 'cancelled', responded_at = now(), updated_at = now()
  where id = v_bk.id;

  v_next_status := public.carpool_sync_status(v_cp.id);

  if v_cp.id is not null and v_cp.deleted_at is null and v_cp.status <> 'cancelled' then
    v_meta := to_char(v_cp.trip_date, 'MM/DD') || ' ' || v_cp.pier ||
      case when v_was_confirmed then '（已釋放 ' || v_bk.seats || ' 位）' else '（撤回申請）' end;
    insert into public.community_notifications (user_id, actor_id, kind, carpool_id, carpool_meta)
    values (v_cp.host_id, v_me, 'carpool_withdrawn', v_cp.id, v_meta);
  end if;

  return jsonb_build_object('status', 'cancelled', 'carpool_status', v_next_status);
end;
$$;

-- 8.8 團長／船家調整船外已佔位數或手動截團
create or replace function public.carpool_update_seats(
  p_carpool_id uuid,
  p_external_booked integer default null,
  p_manual_full boolean default null
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_me uuid := auth.uid();
  v_admin boolean := coalesce(public.is_admin(), false);
  v_cp public.boat_carpools%rowtype;
  v_confirmed integer;
  v_ext integer;
  v_next text;
begin
  if v_me is null then raise exception 'CARPOOL_AUTH_REQUIRED'; end if;

  select * into v_cp from public.boat_carpools where id = p_carpool_id and deleted_at is null for update;
  if not found then raise exception 'CARPOOL_NOT_FOUND'; end if;
  if not v_admin and v_cp.host_id <> v_me then raise exception 'CARPOOL_FORBIDDEN'; end if;
  if v_cp.status = 'cancelled' then raise exception 'CARPOOL_INVALID_STATE'; end if;

  select coalesce(sum(seats), 0)::integer into v_confirmed
  from public.boat_carpool_bookings where carpool_id = v_cp.id and status = 'confirmed';

  v_ext := coalesce(p_external_booked, v_cp.external_booked_seats);
  if v_ext < 0 or (v_ext + v_confirmed) > v_cp.total_seats then
    raise exception 'CARPOOL_BAD_SEATS';
  end if;

  if p_manual_full is true then
    v_ext := greatest(v_ext, v_cp.total_seats - v_confirmed);
  elsif p_manual_full is false and (v_ext + v_confirmed) >= v_cp.total_seats then
    v_ext := greatest(0, v_cp.total_seats - v_confirmed - 1);
  end if;

  v_next := case when (v_ext + v_confirmed) >= v_cp.total_seats then 'full' else 'open' end;

  update public.boat_carpools
  set external_booked_seats = v_ext, status = v_next, updated_at = now()
  where id = v_cp.id;

  return jsonb_build_object(
    'external_booked_seats', v_ext,
    'confirmed_seats', v_confirmed,
    'remaining_seats', greatest(0, v_cp.total_seats - (v_ext + v_confirmed)),
    'status', v_next
  );
end;
$$;

-- 8.9 團長／管理員取消拼船團（自動通知所有待確認及已確認申請人）
create or replace function public.carpool_cancel(
  p_carpool_id uuid,
  p_reason text default ''
)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  v_me uuid := auth.uid();
  v_admin boolean := coalesce(public.is_admin(), false);
  v_cp public.boat_carpools%rowtype;
  v_reason text := left(btrim(coalesce(p_reason, '')), 120);
  v_meta text;
begin
  if v_me is null then raise exception 'CARPOOL_AUTH_REQUIRED'; end if;

  select * into v_cp from public.boat_carpools where id = p_carpool_id and deleted_at is null for update;
  if not found then raise exception 'CARPOOL_NOT_FOUND'; end if;
  if not v_admin and v_cp.host_id <> v_me then raise exception 'CARPOOL_FORBIDDEN'; end if;
  if v_cp.status = 'cancelled' then return true; end if;

  update public.boat_carpools
  set status = 'cancelled', cancel_reason = v_reason, updated_at = now()
  where id = v_cp.id;

  v_meta := to_char(v_cp.trip_date, 'MM/DD') || ' ' || v_cp.pier ||
    case when v_reason <> '' then '：' || left(v_reason, 30) else '' end;

  insert into public.community_notifications (user_id, actor_id, kind, carpool_id, carpool_meta)
  select distinct b.applicant_id, v_me, 'carpool_cancelled', v_cp.id, v_meta
  from public.boat_carpool_bookings b
  where b.carpool_id = v_cp.id and b.status in ('pending', 'confirmed');

  update public.boat_carpool_bookings
  set status = 'cancelled', responded_at = now(), updated_at = now()
  where carpool_id = v_cp.id and status in ('pending', 'confirmed');

  return true;
end;
$$;

-- 8.10 檢舉拼船團
create or replace function public.carpool_report(
  p_carpool_id uuid,
  p_reason text,
  p_detail text default ''
)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  v_me uuid := auth.uid();
  v_cp public.boat_carpools%rowtype;
begin
  if v_me is null or not public.community_account_visible(v_me) then
    raise exception 'CARPOOL_AUTH_REQUIRED';
  end if;
  if p_reason not in ('scam', 'spam', 'unlicensed', 'offensive', 'other') then
    raise exception 'CARPOOL_BAD_INPUT';
  end if;

  select * into v_cp from public.boat_carpools where id = p_carpool_id and deleted_at is null;
  if not found or v_cp.host_id = v_me then
    raise exception 'CARPOOL_UNAVAILABLE';
  end if;

  insert into public.boat_carpool_reports (carpool_id, reporter_id, reason, detail)
  values (p_carpool_id, v_me, p_reason, left(btrim(coalesce(p_detail, '')), 200))
  on conflict (carpool_id, reporter_id) do update
    set reason = excluded.reason, detail = excluded.detail, status = 'open';

  return true;
end;
$$;

-- ============================================================
-- 9. 授權 RPC
-- ============================================================
revoke all on function
  public.carpool_my_merchant_boats(),
  public.carpool_list(text, text, uuid, boolean),
  public.carpool_detail(uuid),
  public.carpool_create(text, date, text, text, text, text, integer, text, integer, integer, text, text, uuid, text),
  public.carpool_apply(uuid, integer, text, text),
  public.carpool_respond(uuid, text),
  public.carpool_withdraw(uuid),
  public.carpool_update_seats(uuid, integer, boolean),
  public.carpool_cancel(uuid, text),
  public.carpool_report(uuid, text, text)
from public, anon, authenticated;

grant execute on function public.carpool_list(text, text, uuid, boolean) to anon, authenticated;
grant execute on function public.carpool_detail(uuid) to anon, authenticated;
grant execute on function
  public.carpool_my_merchant_boats(),
  public.carpool_create(text, date, text, text, text, text, integer, text, integer, integer, text, text, uuid, text),
  public.carpool_apply(uuid, integer, text, text),
  public.carpool_respond(uuid, text),
  public.carpool_withdraw(uuid),
  public.carpool_update_seats(uuid, integer, boolean),
  public.carpool_cancel(uuid, text),
  public.carpool_report(uuid, text, text)
to authenticated;

commit;
