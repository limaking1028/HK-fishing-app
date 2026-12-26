-- ============================================================================
-- migration-prod-1.0.6-all.sql
-- 釣港 v1.0.6 正式庫（lucizjohiycxdynrkjus）一鍵完整遷移腳本
-- 全部冪等可安全重複執行，絕不刪改任何現有用戶／魚獲／商戶／排行榜資料。
-- ============================================================================


-- ----------------------------------------------------------------------------
-- Part 1/9: Push base tables & push_register_device (migration-push-base.sql)
-- ----------------------------------------------------------------------------

-- =====================================================================
-- migration-push-base.sql
-- 建立 iOS / Web 推播基礎資料表與裝置登記 RPC（冪等，可安全重複執行）：
--   1. public.notification_prefs（用戶推播開關與 3 大分類偏好）
--   2. public.device_tokens（APNs / WebPush 裝置 token，啟用嚴格 RLS）
--   3. public.push_register_device(p_token, p_platform, p_token_type)
-- =====================================================================

begin;

create table if not exists public.notification_prefs (
  user_id uuid primary key references auth.users(id) on delete cascade,
  enabled boolean not null default false,
  carpool boolean not null default true,
  community boolean not null default true,
  leaderboard boolean not null default true,
  updated_at timestamptz not null default now()
);

alter table public.notification_prefs enable row level security;

drop policy if exists "notification_prefs_select_own" on public.notification_prefs;
create policy "notification_prefs_select_own"
  on public.notification_prefs for select to authenticated
  using (auth.uid() = user_id);

drop policy if exists "notification_prefs_insert_own" on public.notification_prefs;
create policy "notification_prefs_insert_own"
  on public.notification_prefs for insert to authenticated
  with check (auth.uid() = user_id);

drop policy if exists "notification_prefs_update_own" on public.notification_prefs;
create policy "notification_prefs_update_own"
  on public.notification_prefs for update to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create table if not exists public.device_tokens (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  token text not null unique,
  platform text not null check (platform in ('ios', 'android', 'web')),
  token_type text not null check (token_type in ('apns', 'fcm', 'webpush')),
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_device_tokens_user_active
  on public.device_tokens (user_id, enabled, token_type);

alter table public.device_tokens enable row level security;

drop policy if exists "device_tokens_select_own" on public.device_tokens;
create policy "device_tokens_select_own"
  on public.device_tokens for select to authenticated
  using (auth.uid() = user_id);

drop policy if exists "device_tokens_update_own" on public.device_tokens;
create policy "device_tokens_update_own"
  on public.device_tokens for update to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "device_tokens_delete_own" on public.device_tokens;
create policy "device_tokens_delete_own"
  on public.device_tokens for delete to authenticated
  using (auth.uid() = user_id);

create or replace function public.push_register_device(
  p_token text,
  p_platform text,
  p_token_type text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_token text := trim(coalesce(p_token, ''));
  v_platform text := lower(trim(coalesce(p_platform, '')));
  v_type text := lower(trim(coalesce(p_token_type, '')));
begin
  if v_uid is null then
    raise exception 'AUTH_REQUIRED';
  end if;
  if char_length(v_token) < 16 or char_length(v_token) > 4096 then
    raise exception 'INVALID_PUSH_TOKEN';
  end if;
  if v_platform not in ('ios', 'android', 'web') then
    raise exception 'INVALID_PUSH_PLATFORM';
  end if;
  if v_type not in ('apns', 'fcm', 'webpush') then
    raise exception 'INVALID_PUSH_TOKEN_TYPE';
  end if;

  insert into public.device_tokens (user_id, token, platform, token_type, enabled, updated_at)
  values (v_uid, v_token, v_platform, v_type, true, now())
  on conflict (token) do update
    set user_id = excluded.user_id,
        platform = excluded.platform,
        token_type = excluded.token_type,
        enabled = true,
        updated_at = now();
end;
$$;

revoke all on function public.push_register_device(text, text, text) from public, anon;
grant execute on function public.push_register_device(text, text, text) to authenticated;

notify pgrst, 'reload schema';

commit;


-- ----------------------------------------------------------------------------
-- Part 2/9: Boat carpool v1 (tables, RLS, notifications, RPCs) (migration-boat-carpool.sql)
-- ----------------------------------------------------------------------------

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


-- ----------------------------------------------------------------------------
-- Part 3/9: Boat carpool v2 (share_type, deposits, templates) (migration-boat-carpool-v2.sql)
-- ----------------------------------------------------------------------------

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


-- ----------------------------------------------------------------------------
-- Part 4/9: Boat carpool v4 (verified overview, inquiry reply) (migration-boat-carpool-v4.sql)
-- ----------------------------------------------------------------------------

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


-- ----------------------------------------------------------------------------
-- Part 5/9: Boat carpool v6 (anti-gaming verified boats stats) (migration-boat-carpool-v6.sql)
-- ----------------------------------------------------------------------------

-- 釣港：船家／用戶拼船（夾船）系統 v6 增量升級
-- ⚠️ 只可喺測試庫 qyijyrcbzalvqiautvjf 執行；正式庫 lucizjohiycxdynrkjus 未獲另一次批准前唔准套用。
-- 變更內容（只更新 2 個 RPC 函數，唔改任何資料表結構、唔影響任何現有資料）：
--   1. public.carpool_verified_boats(p_region text default null)：
--      - 成團次數（本月／總累計）：只計至少有 1 位釣港 App 內真實確認釣友（confirmed_seats >= 1）且已出發、冇取消嘅直開團。
--      - 服務釣友數（本月／總累計）：只累計釣港 App 內真實已確認人數（confirmed_seats），唔再計船家手動填嘅「已有人數」，徹底杜絕刷榜。
--   2. public.carpool_create(...)：
--      - 出發日期上限改為今日起計未來 14 日內（CARPOOL_BAD_DATE）。
--      - 每隻認證船（merchant_id）同一日最多只可開 1 個未取消嘅直開團（CARPOOL_BOAT_DAILY_LIMIT）。
--      - 每隻認證船（merchant_id）同時最多只可有 5 個招募中（open）嘅團，滿員／過期／取消即自動釋放配額（CARPOOL_BOAT_OPEN_LIMIT）。
--      - 普通用戶同時最多只可有 3 個招募中（open）嘅釣友夾船團（CARPOOL_OPEN_LIMIT）。

begin;

-- 1. 更新 carpool_verified_boats：100% 只計釣港真實確認釣友（防刷榜）
create or replace function public.carpool_verified_boats(
  p_region text default null
)
returns jsonb language sql stable security definer set search_path = '' as $$
  with bounds as (
    select
      (date_trunc('month', now() at time zone 'Asia/Hong_Kong') at time zone 'Asia/Hong_Kong') as hk_month_start
  ),
  boat_trips as (
    select
      cp.id,
      cp.merchant_id,
      cp.kind,
      cp.status,
      cp.trip_date,
      cp.departure_at,
      cp.total_seats,
      coalesce((
        select sum(b.seats)::integer
        from public.boat_carpool_bookings b
        where b.carpool_id = cp.id and b.status = 'confirmed'
      ), 0) as confirmed_seats
    from public.boat_carpools cp
    where cp.merchant_id is not null
      and cp.deleted_at is null
  ),
  boat_stats as (
    select
      bt.merchant_id,
      -- 累計總成團（已出發、冇取消、至少 1 位釣港用戶已確認）
      count(*) filter (
        where bt.kind = 'boat_direct'
          and bt.status <> 'cancelled'
          and bt.departure_at < now()
          and bt.confirmed_seats >= 1
      )::integer as completed_trips,
      -- 累計總服務釣友（只計釣港真實確認人數 confirmed_seats）
      coalesce(sum(least(bt.total_seats, bt.confirmed_seats)) filter (
        where bt.kind = 'boat_direct'
          and bt.status <> 'cancelled'
          and bt.departure_at < now()
          and bt.confirmed_seats >= 1
      ), 0)::integer as served_anglers,
      -- 本月成團（香港時間每月 1 號 00:00 自動清零重算）
      count(*) filter (
        where bt.kind = 'boat_direct'
          and bt.status <> 'cancelled'
          and bt.departure_at < now()
          and bt.departure_at >= bnd.hk_month_start
          and bt.confirmed_seats >= 1
      )::integer as monthly_completed_trips,
      -- 本月服務釣友（只計釣港真實確認人數 confirmed_seats）
      coalesce(sum(least(bt.total_seats, bt.confirmed_seats)) filter (
        where bt.kind = 'boat_direct'
          and bt.status <> 'cancelled'
          and bt.departure_at < now()
          and bt.departure_at >= bnd.hk_month_start
          and bt.confirmed_seats >= 1
      ), 0)::integer as monthly_served_anglers,
      count(*) filter (
        where bt.status = 'open' and bt.departure_at >= now()
      )::integer as open_trips,
      count(*) filter (
        where bt.status in ('open', 'full') and bt.departure_at >= now()
      )::integer as upcoming_trips,
      min(bt.trip_date) filter (
        where bt.status = 'open' and bt.departure_at >= now()
      ) as next_trip_date,
      bool_or(bt.kind = 'boat_direct') as has_direct_trip
    from boat_trips bt
    cross join bounds bnd
    group by bt.merchant_id
  )
  select coalesce(jsonb_agg(item order by
    case when item.monthly_completed_trips > 0 then 0 else 1 end,
    item.monthly_completed_trips desc,
    item.monthly_served_anglers desc,
    case when item.open_trips > 0 then 0 else 1 end,
    item.completed_trips desc,
    item.served_anglers desc,
    item.name asc
  ), '[]'::jsonb)
  from (
    select
      m.id,
      m.name,
      m.region,
      coalesce(nullif(btrim(m.departure_pier), ''), nullif(btrim(m.departure), ''), m.region) as pier,
      m.price_from,
      m.capacity,
      m.photo_url,
      coalesce(st.monthly_completed_trips, 0) as monthly_completed_trips,
      coalesce(st.monthly_served_anglers, 0) as monthly_served_anglers,
      coalesce(st.completed_trips, 0) as completed_trips,
      coalesce(st.served_anglers, 0) as served_anglers,
      coalesce(st.open_trips, 0) as open_trips,
      coalesce(st.upcoming_trips, 0) as upcoming_trips,
      st.next_trip_date,
      m.carpool_verified_until as verified_until
    from public.merchants m
    left join boat_stats st on st.merchant_id = m.id
    where m.type = 'boat'
      and m.is_active
      and (m.carpool_verified_until is null or m.carpool_verified_until > now())
      and (m.owner_user_id is not null or coalesce(st.has_direct_trip, false))
      and (p_region is null or m.region = p_region)
    limit 60
  ) item;
$$;

revoke all on function public.carpool_verified_boats(text) from public, anon, authenticated;
grant execute on function public.carpool_verified_boats(text) to anon, authenticated;

-- 2. 更新 carpool_create：14 日開團窗口、每隻認證船每日限開 1 團、同時最多 5 個招募中團（普通釣友最多 3 團）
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
  v_hk_today date := (now() at time zone 'Asia/Hong_Kong')::date;
  v_open_count integer;
  v_same_day_count integer;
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

  if p_trip_date is null or v_time_range = '' or v_region = '' or v_pier = '' then
    raise exception 'CARPOOL_BAD_INPUT';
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

    -- 每隻認證船同一日最多開 1 團（取消後先可再開）
    if p_merchant_id is not null then
      select count(*) into v_same_day_count
      from public.boat_carpools
      where merchant_id = p_merchant_id
        and kind = 'boat_direct'
        and trip_date = p_trip_date
        and deleted_at is null
        and status <> 'cancelled';
      if v_same_day_count >= 1 then
        raise exception 'CARPOOL_BOAT_DAILY_LIMIT';
      end if;

      -- 每隻認證船同時最多 5 個招募中（open）嘅團（滿員／過期／取消自動釋放配額）
      select count(*) into v_open_count
      from public.boat_carpools
      where merchant_id = p_merchant_id
        and kind = 'boat_direct'
        and deleted_at is null
        and status = 'open'
        and departure_at >= now();
      if v_open_count >= 5 then
        raise exception 'CARPOOL_BOAT_OPEN_LIMIT';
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
        and deleted_at is null and status = 'open'
        and departure_at >= now();
      if v_open_count >= 3 then
        raise exception 'CARPOOL_OPEN_LIMIT';
      end if;
    end if;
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

  if v_departure < now() - interval '1 hour' or p_trip_date > (v_hk_today + 14) then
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

revoke all on function public.carpool_create(text, date, text, text, text, text, integer, text, integer, integer, text, text, uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.carpool_create(text, date, text, text, text, text, integer, text, integer, integer, text, text, uuid, text, text, text) to authenticated;

commit;


-- ----------------------------------------------------------------------------
-- Part 6/9: Boat carpool v7 (angler anti-freeride posting limits) (migration-boat-carpool-v7.sql)
-- ----------------------------------------------------------------------------

-- 釣港：船家／用戶拼船（夾船）系統 v7 增量升級（對應前端 Carpool v16）
-- ⚠️ 只可喺測試庫 qyijyrcbzalvqiautvjf 執行；正式庫 lucizjohiycxdynrkjus 未獲另一次批准前唔准套用。
-- 變更內容（只更新 public.carpool_create 函數，唔改任何資料表結構、唔影響任何現有資料）：
--   普通釣友（angler_share，非管理員）防商業白嫖開團上限：
--   1. 同時招募中（open）最多 2 個團（CARPOOL_OPEN_LIMIT，原為 3 個）。
--   2. 每日最多發起 1 個團（以香港時間當日 created_at 計，防開完取消刷頂，CARPOOL_ANGLER_DAILY_LIMIT）。
--   3. 每月最多 6 個團（以香港時間當月 created_at 計，只計未取消團，打風取消唔扣名額，CARPOOL_ANGLER_MONTHLY_LIMIT）。
--   認證船家（boat_direct）維持每隻船每日最多 1 團 ＋ 同時最多 5 個招募中團 ＋ 每月無限團。

begin;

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
  v_hk_today date := (now() at time zone 'Asia/Hong_Kong')::date;
  v_hk_month_start timestamp := date_trunc('month', now() at time zone 'Asia/Hong_Kong');
  v_open_count integer;
  v_same_day_count integer;
  v_angler_daily_count integer;
  v_angler_monthly_count integer;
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

  if p_trip_date is null or v_time_range = '' or v_region = '' or v_pier = '' then
    raise exception 'CARPOOL_BAD_INPUT';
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

    -- 每隻認證船同一日最多開 1 團（取消後先可再開）
    if p_merchant_id is not null then
      select count(*) into v_same_day_count
      from public.boat_carpools
      where merchant_id = p_merchant_id
        and kind = 'boat_direct'
        and trip_date = p_trip_date
        and deleted_at is null
        and status <> 'cancelled';
      if v_same_day_count >= 1 then
        raise exception 'CARPOOL_BOAT_DAILY_LIMIT';
      end if;

      -- 每隻認證船同時最多 5 個招募中（open）嘅團（滿員／過期／取消自動釋放配額）
      select count(*) into v_open_count
      from public.boat_carpools
      where merchant_id = p_merchant_id
        and kind = 'boat_direct'
        and deleted_at is null
        and status = 'open'
        and departure_at >= now();
      if v_open_count >= 5 then
        raise exception 'CARPOOL_BOAT_OPEN_LIMIT';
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
      -- 1) 同時招募中最多 2 個團
      select count(*) into v_open_count
      from public.boat_carpools
      where host_id = v_me and kind = 'angler_share'
        and deleted_at is null and status = 'open'
        and departure_at >= now();
      if v_open_count >= 2 then
        raise exception 'CARPOOL_OPEN_LIMIT';
      end if;

      -- 2) 每日最多發起 1 個團（香港時間當日計，含取消團防刷頂）
      select count(*) into v_angler_daily_count
      from public.boat_carpools
      where host_id = v_me and kind = 'angler_share'
        and deleted_at is null
        and (created_at at time zone 'Asia/Hong_Kong')::date = v_hk_today;
      if v_angler_daily_count >= 1 then
        raise exception 'CARPOOL_ANGLER_DAILY_LIMIT';
      end if;

      -- 3) 每月最多 6 個未取消團（香港時間當月計，打風取消唔扣名額）
      select count(*) into v_angler_monthly_count
      from public.boat_carpools
      where host_id = v_me and kind = 'angler_share'
        and deleted_at is null
        and status <> 'cancelled'
        and date_trunc('month', created_at at time zone 'Asia/Hong_Kong') = v_hk_month_start;
      if v_angler_monthly_count >= 6 then
        raise exception 'CARPOOL_ANGLER_MONTHLY_LIMIT';
      end if;
    end if;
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

  if v_departure < now() - interval '1 hour' or p_trip_date > (v_hk_today + 14) then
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

revoke all on function public.carpool_create(text, date, text, text, text, text, integer, text, integer, integer, text, text, uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.carpool_create(text, date, text, text, text, text, integer, text, integer, integer, text, text, uuid, text, text, text) to authenticated;

commit;


-- ----------------------------------------------------------------------------
-- Part 7/9: v19 push 3-category prefs & AI fish samples (50/day) (migration-v19-push-ai-thumbs.sql)
-- ----------------------------------------------------------------------------

-- =====================================================================
-- Migration v19:
--   1. notification_prefs 新增 3 大類開關（carpool / community / leaderboard）
--   2. AI 認魚訓練相片獨立收集表 ai_fish_samples + 私人 bucket ai-fish-samples
--   3. RPC：ai_fish_samples_stats / ai_fish_samples_submit / ai_fish_samples_admin_list / ai_fish_samples_admin_delete
-- =====================================================================

-- 1. 簡化通知偏好：新增 3 大類欄位（保留舊欄位向下兼容）
do $$
begin
  if to_regclass('public.notification_prefs') is not null then
    alter table public.notification_prefs
      add column if not exists carpool boolean not null default true,
      add column if not exists community boolean not null default true,
      add column if not exists leaderboard boolean not null default true;
  end if;
end $$;

-- 2. 獨立私人儲存桶：ai-fish-samples（只存放 AI 訓練魚相，唔公開）
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'ai-fish-samples',
  'ai-fish-samples',
  false,
  5242880,
  array['image/jpeg', 'image/png', 'image/webp']
)
on conflict (id) do update
set public = false,
    file_size_limit = 5242880,
    allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp'];

-- 只允許已登入用戶上載到自己資料夾 {uid}/...，禁止公開讀取
drop policy if exists "ai_fish_samples_upload_own" on storage.objects;
create policy "ai_fish_samples_upload_own"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'ai-fish-samples'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists "ai_fish_samples_delete_admin" on storage.objects;
create policy "ai_fish_samples_delete_admin"
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'ai-fish-samples'
    and public.is_admin() is true
  );

-- 3. AI 認魚訓練樣本資料表（完全獨立於 catches 與排行榜）
create table if not exists public.ai_fish_samples (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  species text not null check (char_length(trim(species)) between 1 and 60),
  storage_path text not null unique,
  status text not null default 'collected' check (status in ('collected', 'verified', 'rejected')),
  created_at timestamptz not null default now()
);

create index if not exists idx_ai_fish_samples_species
  on public.ai_fish_samples (species) where status <> 'rejected';
create index if not exists idx_ai_fish_samples_user_created
  on public.ai_fish_samples (user_id, created_at desc);

alter table public.ai_fish_samples enable row level security;
revoke all on table public.ai_fish_samples from public, anon, authenticated;

-- 4. 查詢統計（全港總數、目標 3000、個人貢獻數、今日餘額、各魚種張數）
create or replace function public.ai_fish_samples_stats()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_total integer := 0;
  v_mine integer := 0;
  v_today integer := 0;
  v_daily_limit constant integer := 50;
  v_goal constant integer := 3000;
  v_hk_today date := (now() at time zone 'Asia/Hong_Kong')::date;
  v_species jsonb := '{}'::jsonb;
begin
  select count(*)::int into v_total
  from public.ai_fish_samples
  where status <> 'rejected';

  select coalesce(jsonb_object_agg(species, cnt), '{}'::jsonb) into v_species
  from (
    select species, count(*)::int as cnt
    from public.ai_fish_samples
    where status <> 'rejected'
    group by species
  ) s;

  if v_uid is not null then
    select count(*)::int into v_mine
    from public.ai_fish_samples
    where user_id = v_uid and status <> 'rejected';

    select count(*)::int into v_today
    from public.ai_fish_samples
    where user_id = v_uid
      and (created_at at time zone 'Asia/Hong_Kong')::date = v_hk_today;
  end if;

  return jsonb_build_object(
    'total_count', v_total,
    'goal_count', v_goal,
    'my_count', v_mine,
    'daily_limit', v_daily_limit,
    'daily_used', v_today,
    'daily_remaining', greatest(0, v_daily_limit - v_today),
    'species_counts', v_species
  );
end;
$$;

-- 5. 批量提交 AI 訓練魚相（驗證身份、路徑歸屬與每日 50 張上限）
create or replace function public.ai_fish_samples_submit(
  p_species text,
  p_paths text[]
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_species text := trim(coalesce(p_species, ''));
  v_daily_limit constant integer := 50;
  v_hk_today date := (now() at time zone 'Asia/Hong_Kong')::date;
  v_today integer := 0;
  v_clean_paths text[];
  v_inserted integer := 0;
  v_path text;
begin
  if v_uid is null then
    raise exception 'AUTH_REQUIRED';
  end if;

  if v_species = '' or char_length(v_species) > 60 or v_species in ('其他', '其他魚種', '未知', '未知魚種') then
    raise exception 'AI_SAMPLE_BAD_SPECIES';
  end if;

  select array_agg(distinct trim(x))
  into v_clean_paths
  from unnest(coalesce(p_paths, array[]::text[])) as x
  where trim(coalesce(x, '')) <> '';

  if v_clean_paths is null or array_length(v_clean_paths, 1) is null then
    raise exception 'AI_SAMPLE_NO_PATHS';
  end if;

  if array_length(v_clean_paths, 1) > 10 then
    raise exception 'AI_SAMPLE_BATCH_LIMIT';
  end if;

  -- 確保每條路徑都屬於當前用戶資料夾
  foreach v_path in array v_clean_paths loop
    if position(v_uid::text || '/' in v_path) <> 1 or position('..' in v_path) > 0 then
      raise exception 'AI_SAMPLE_BAD_PATH';
    end if;
  end loop;

  select count(*)::int into v_today
  from public.ai_fish_samples
  where user_id = v_uid
    and (created_at at time zone 'Asia/Hong_Kong')::date = v_hk_today;

  if v_today + array_length(v_clean_paths, 1) > v_daily_limit then
    raise exception 'AI_SAMPLE_DAILY_LIMIT';
  end if;

  insert into public.ai_fish_samples (user_id, species, storage_path)
  select v_uid, v_species, p
  from unnest(v_clean_paths) as p
  on conflict (storage_path) do nothing;

  get diagnostics v_inserted = row_count;

  return public.ai_fish_samples_stats() || jsonb_build_object('inserted', v_inserted);
end;
$$;

-- 6. 管理員檢視／移除不合規格樣本
create or replace function public.ai_fish_samples_admin_delete(p_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  if public.is_admin() is not true then
    raise exception 'FORBIDDEN';
  end if;
  update public.ai_fish_samples set status = 'rejected' where id = p_id;
  return found;
end;
$$;

revoke all on function public.ai_fish_samples_stats() from public;
grant execute on function public.ai_fish_samples_stats() to anon, authenticated;

revoke all on function public.ai_fish_samples_submit(text, text[]) from public, anon;
grant execute on function public.ai_fish_samples_submit(text, text[]) to authenticated;

revoke all on function public.ai_fish_samples_admin_delete(uuid) from public, anon;
grant execute on function public.ai_fish_samples_admin_delete(uuid) to authenticated;


-- ----------------------------------------------------------------------------
-- Part 8/9: v234 sync 61 species limits (migration-v234-species-limits-sync.sql)
-- ----------------------------------------------------------------------------

-- ============================================================
-- migration-v234-species-limits-sync.sql
--
-- 1. 補齊先前已於百科 FISH_SPECIES 出現但漏入 public.species_limits 的 5 種魚：
--    黑點土鯆、黑點多紀魨、石崇、老虎魚、石頭魚
-- 2. 加入新一批 11 種香港常見魚種：
--    奄釘、烏絲斑、黃釘、老虎斑、東星斑、老鼠斑、絲鱲、池魚、青鱗、大眼雞、鶴針
-- 3. 同步後 public.species_limits 與前端 FISH_SPECIES / lib/leaderboard.js 均為 61 種魚。
--
-- 執行方式：於 Supabase SQL Editor 貼上執行（冪等，可重複執行）。
-- 還原方式：執行 rollback-v234-species-limits-sync.sql。
-- ============================================================

insert into public.species_limits (species, max_kg) values
  -- 先前漏掉的 5 種魚
  ('黑點土鯆', 59),
  ('黑點多紀魨', 2),
  ('石崇', 2),
  ('老虎魚', 0.5),
  ('石頭魚', 3),
  -- 新一批 11 種魚
  ('奄釘', 5),
  ('烏絲斑', 2),
  ('黃釘', 5),
  ('老虎斑', 25),
  ('東星斑', 15),
  ('老鼠斑', 10),
  ('絲鱲', 5),
  ('池魚', 1.5),
  ('青鱗', 0.5),
  ('大眼雞', 3),
  ('鶴針', 5)
on conflict (species) do update set max_kg = excluded.max_kg;


-- ----------------------------------------------------------------------------
-- Part 9/9: v24 dynamic carpool regions config & RPCs (migration-v24-carpool-regions.sql)
-- ----------------------------------------------------------------------------

-- 測試庫 qyijyrcbzalvqiautvjf 用。拼船地區清單動態管理（app_config + 公開讀取 RPC + 管理員更新 RPC）。
-- 正式庫 lucizjohiycxdynrkjus 待正式發版批准後執行。
-- 可重複執行（冪等），唔改 app_config 表結構與 RLS。

begin;

insert into public.app_config (key, value)
values ('carpool_regions', '["西貢","流浮山","大埔","離島"]'::jsonb)
on conflict (key) do nothing;

create or replace function public.carpool_get_regions()
returns text[]
language sql
stable
security definer
set search_path = public
as $$
  with raw_cfg as (
    select value
      from public.app_config
     where key = 'carpool_regions'
       and jsonb_typeof(value) = 'array'
  ),
  parsed as (
    select array_agg(cleaned order by ord) as regions
      from (
        select btrim(elem) as cleaned, ord
          from raw_cfg,
               jsonb_array_elements_text(raw_cfg.value) with ordinality as t(elem, ord)
         where btrim(elem) <> ''
           and btrim(elem) <> '其他'
      ) s
  )
  select case
    when coalesce(array_length((select regions from parsed), 1), 0) > 0
      then (select regions from parsed)
    else array['西貢', '流浮山', '大埔', '離島']::text[]
  end;
$$;

create or replace function public.admin_set_carpool_regions(p_regions text[])
returns text[]
language plpgsql
security definer
set search_path = public
as $$
declare
  v_clean text[] := array[]::text[];
  v_item text;
  v_raw text;
begin
  if public.is_admin() is not true then
    raise exception 'forbidden';
  end if;

  if p_regions is null then
    raise exception 'regions_required';
  end if;

  foreach v_raw in array p_regions loop
    v_item := left(btrim(coalesce(v_raw, '')), 20);
    if v_item <> '' and v_item <> '其他' and not (v_item = any(v_clean)) then
      v_clean := array_append(v_clean, v_item);
    end if;
  end loop;

  if coalesce(array_length(v_clean, 1), 0) < 1 then
    raise exception 'regions_empty';
  end if;

  if array_length(v_clean, 1) > 24 then
    raise exception 'regions_too_many';
  end if;

  insert into public.app_config (key, value)
  values ('carpool_regions', to_jsonb(v_clean))
  on conflict (key) do update set value = excluded.value;

  if to_regprocedure('public.admin_log(text, text, text, jsonb)') is not null then
    perform public.admin_log(
      'carpool_regions_update',
      'config',
      'carpool_regions',
      jsonb_build_object('regions', v_clean)
    );
  end if;

  return v_clean;
end;
$$;

revoke all on function public.carpool_get_regions() from public;
grant execute on function public.carpool_get_regions() to anon, authenticated;

revoke all on function public.admin_set_carpool_regions(text[]) from public, anon;
grant execute on function public.admin_set_carpool_regions(text[]) to authenticated;

notify pgrst, 'reload schema';

commit;


-- ----------------------------------------------------------------------------
-- 驗證結果（確認全部新表與核心 RPC 已就緒）
-- ----------------------------------------------------------------------------
notify pgrst, 'reload schema';

select
  to_regclass('public.notification_prefs') as notification_prefs,
  to_regclass('public.device_tokens') as device_tokens,
  to_regclass('public.boat_carpools') as boat_carpools,
  to_regclass('public.boat_carpool_bookings') as boat_carpool_bookings,
  to_regclass('public.ai_fish_samples') as ai_fish_samples,
  to_regprocedure('public.push_register_device(text,text,text)') as fn_push_reg,
  to_regprocedure('public.carpool_verified_boats(text)') as fn_carpool_boats,
  to_regprocedure('public.carpool_get_regions()') as fn_carpool_regions,
  to_regprocedure('public.ai_fish_samples_stats()') as fn_ai_stats,
  (select count(*) from public.species_limits) as species_limits_count;
