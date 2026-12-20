-- 釣港：船家／用戶拼船（夾船）系統 v3 增量升級（認證船家實績榜 RPC）
-- ⚠️ 只可喺測試庫 qyijyrcbzalvqiautvjf 執行；正式庫 lucizjohiycxdynrkjus 未獲另一次批准前唔准套用。
-- 新增：
--   - public.carpool_verified_boats(p_region text default null)：
--     回傳釣港認證船家名錄＋客觀正面實績（累計成團次數、累計服務釣友、現正招募團數、最近出船日），
--     唔包含任何私人聯絡資料或負評。

begin;

create or replace function public.carpool_verified_boats(
  p_region text default null
)
returns jsonb language sql stable security definer set search_path = '' as $$
  with boat_trips as (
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
    group by bt.merchant_id
  )
  select coalesce(jsonb_agg(item order by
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
