-- 釣港：船家／用戶拼船（夾船）系統 v5 增量升級（每月重算 Top 3 實績榜 RPC）
-- ⚠️ 只可喺測試庫 qyijyrcbzalvqiautvjf 執行；正式庫 lucizjohiycxdynrkjus 未獲另一次批准前唔准套用。
-- 變更內容（只更新 1 個查詢函數，唔改任何資料表結構、唔影響任何現有資料）：
--   - public.carpool_verified_boats(p_region text default null)：
--     新增每月實時統計欄位 monthly_completed_trips / monthly_served_anglers
--     （香港時間每月 1 號 00:00 自動清零重算，用於金／銀／銅皇冠與大廳 Top 3 置頂），
--     同時保留累計總實績 completed_trips / served_anglers。

begin;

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
      cp.external_booked_seats,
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
      -- 累計總成團（已出發、冇取消、有真實報名）
      count(*) filter (
        where bt.kind = 'boat_direct'
          and bt.status <> 'cancelled'
          and bt.departure_at < now()
          and (bt.confirmed_seats >= 1 or bt.external_booked_seats + bt.confirmed_seats >= 2)
      )::integer as completed_trips,
      coalesce(sum(least(bt.total_seats, bt.external_booked_seats + bt.confirmed_seats)) filter (
        where bt.kind = 'boat_direct'
          and bt.status <> 'cancelled'
          and bt.departure_at < now()
          and (bt.confirmed_seats >= 1 or bt.external_booked_seats + bt.confirmed_seats >= 2)
      ), 0)::integer as served_anglers,
      -- 本月成團（香港時間當月 1 號 00:00 起即時重算）
      count(*) filter (
        where bt.kind = 'boat_direct'
          and bt.status <> 'cancelled'
          and bt.departure_at < now()
          and bt.departure_at >= bnd.hk_month_start
          and (bt.confirmed_seats >= 1 or bt.external_booked_seats + bt.confirmed_seats >= 2)
      )::integer as monthly_completed_trips,
      coalesce(sum(least(bt.total_seats, bt.external_booked_seats + bt.confirmed_seats)) filter (
        where bt.kind = 'boat_direct'
          and bt.status <> 'cancelled'
          and bt.departure_at < now()
          and bt.departure_at >= bnd.hk_month_start
          and (bt.confirmed_seats >= 1 or bt.external_booked_seats + bt.confirmed_seats >= 2)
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

commit;
