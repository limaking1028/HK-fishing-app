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
