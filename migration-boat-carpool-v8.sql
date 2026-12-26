-- 釣港：船家／用戶拼船（夾船）系統 v8 增量升級
-- 變更內容（只更新 public.carpool_create 函數，唔改任何資料表結構、唔影響現有資料）：
--   普通釣友（angler_share，非管理員）開團上限調整：
--   1. 同時招募中（open）最多 2 個團（CARPOOL_OPEN_LIMIT）。
--   2. 每日最多 1 個未取消團（已取消唔扣名額，填錯資料取消後可即刻重發）；
--      另設當日總建立次數（含已取消）上限 3 次作防洗版刷頂兜底（CARPOOL_ANGLER_DAILY_LIMIT）。
--   3. 每月最多 6 個未取消團（已取消唔扣名額，CARPOOL_ANGLER_MONTHLY_LIMIT）。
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
  v_angler_daily_total_count integer;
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

      -- 2) 每日最多 1 個未取消團（已取消唔扣當日名額，方便填錯資料取消重開）
      select count(*) into v_angler_daily_count
      from public.boat_carpools
      where host_id = v_me and kind = 'angler_share'
        and deleted_at is null
        and status <> 'cancelled'
        and (created_at at time zone 'Asia/Hong_Kong')::date = v_hk_today;
      if v_angler_daily_count >= 1 then
        raise exception 'CARPOOL_ANGLER_DAILY_LIMIT';
      end if;

      -- 2b) 防洗版兜底：當日總建立（含已取消）最多 3 次
      select count(*) into v_angler_daily_total_count
      from public.boat_carpools
      where host_id = v_me and kind = 'angler_share'
        and deleted_at is null
        and (created_at at time zone 'Asia/Hong_Kong')::date = v_hk_today;
      if v_angler_daily_total_count >= 3 then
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
