-- 釣港後台 v3 熱修（Hotfix）：
--   1. 修正 admin_carpool_overview 內 PostgreSQL 保留字 `full` 導致「拼船大廳載入失敗」
--   2. 補上 ai-fish-samples 私人儲存桶嘅管理員 SELECT 讀取權限，修正 AI 認魚樣本顯示「載入中／無權限」
-- 本腳本可重複執行（idempotent），唔影響任何現有資料。

begin;

-- 1. 修正 admin_carpool_overview（改用 open_cnt / full_cnt / cancelled_cnt / trip_rows，避開 PostgreSQL 保留字）
create or replace function public.admin_carpool_overview(
  p_status text default null,
  p_limit integer default 100
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_status text := nullif(btrim(coalesce(p_status, '')), '');
  v_limit integer := least(greatest(coalesce(p_limit, 100), 1), 300);
  v_result jsonb;
begin
  if not coalesce((select public.is_admin()), false) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  if to_regclass('public.boat_carpools') is null then
    return jsonb_build_object('enabled', false);
  end if;

  if v_status not in ('open', 'full', 'cancelled') then
    v_status := null;
  end if;

  execute $q$
    with counts as (
      select
        count(*) filter (where status = 'open')::int as open_cnt,
        count(*) filter (where status = 'full')::int as full_cnt,
        count(*) filter (where status = 'cancelled')::int as cancelled_cnt,
        count(*) filter (where kind = 'boat_direct')::int as boat_direct_cnt,
        count(*) filter (where kind <> 'boat_direct')::int as angler_share_cnt
      from public.boat_carpools
      where deleted_at is null
    ),
    b_counts as (
      select
        coalesce(sum(seats) filter (where status = 'confirmed'), 0)::int as bookings_confirmed,
        coalesce(count(*) filter (where status = 'pending'), 0)::int as bookings_pending
      from public.boat_carpool_bookings
    ),
    trip_rows as (
      select
        bc.id,
        bc.kind,
        bc.booking_mode,
        bc.trip_date,
        bc.time_range,
        bc.departure_at,
        bc.region,
        bc.pier,
        bc.method,
        bc.price_per_person,
        bc.price_note,
        bc.total_seats,
        bc.external_booked_seats,
        coalesce((
          select sum(b.seats)::int
          from public.boat_carpool_bookings b
          where b.carpool_id = bc.id and b.status = 'confirmed'
        ), 0) as confirmed_seats,
        coalesce((
          select count(*)::int
          from public.boat_carpool_bookings b
          where b.carpool_id = bc.id and b.status = 'pending'
        ), 0) as pending_seats,
        bc.status,
        bc.cancel_reason,
        bc.created_at,
        bc.host_id,
        u.display_name as host_name,
        m.name as boat_name
      from public.boat_carpools bc
      left join public.users u on u.id = bc.host_id
      left join public.merchants m on m.id = bc.merchant_id
      where bc.deleted_at is null
        and ($1 is null or bc.status = $1)
      order by bc.created_at desc
      limit $2
    )
    select jsonb_build_object(
      'enabled', true,
      'counts', jsonb_build_object(
        'open', (select open_cnt from counts),
        'full', (select full_cnt from counts),
        'cancelled', (select cancelled_cnt from counts),
        'boat_direct', (select boat_direct_cnt from counts),
        'angler_share', (select angler_share_cnt from counts),
        'bookings_confirmed', (select bookings_confirmed from b_counts),
        'bookings_pending', (select bookings_pending from b_counts)
      ),
      'trips', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', r.id,
          'kind', r.kind,
          'booking_mode', r.booking_mode,
          'trip_date', r.trip_date,
          'time_range', r.time_range,
          'departure_at', r.departure_at,
          'region', r.region,
          'pier', r.pier,
          'method', r.method,
          'price_per_person', r.price_per_person,
          'price_note', r.price_note,
          'total_seats', r.total_seats,
          'external_booked_seats', r.external_booked_seats,
          'confirmed_seats', r.confirmed_seats,
          'pending_seats', r.pending_seats,
          'status', r.status,
          'cancel_reason', r.cancel_reason,
          'created_at', r.created_at,
          'host_id', r.host_id,
          'host_name', r.host_name,
          'boat_name', r.boat_name
        ) order by r.created_at desc)
        from trip_rows r
      ), '[]'::jsonb)
    )
  $q$ into v_result using v_status, v_limit;

  return v_result;
end;
$$;

revoke all on function public.admin_carpool_overview(text, integer) from public, anon, authenticated;
grant execute on function public.admin_carpool_overview(text, integer) to authenticated;

-- 2. 補上 ai-fish-samples 私人儲存桶嘅管理員讀取（SELECT）權限，讓後台可以產生簽名縮圖
drop policy if exists "ai_fish_samples_read_admin" on storage.objects;
create policy "ai_fish_samples_read_admin"
  on storage.objects for select to authenticated
  using (
    bucket_id = 'ai-fish-samples'
    and coalesce((select public.is_admin()), false)
  );

notify pgrst, 'reload schema';

commit;
