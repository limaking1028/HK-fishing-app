-- ============================================================
-- Migration v239: 全港釣況脈搏 RPC（V1.9 今日釣況分頁）
--
-- 提供：
--   1. 近 30 日全港非測試實釣熱門魚種 Top 3（門檻：>= 10 條 且 >= 3 位釣友）
--      ＋ 釣港歷史累積熱門魚種 Top 3（二級保底，門檻：>= 10 條 且 >= 3 位釣友）
--   2. 近 30 日全港熱門公開釣點 Top 3 魚數（僅限 public_spots 上架釣點；門檻：>= 5 條 且 >= 2 位釣友）
--      ＋ 釣港歷史累積熱門公開釣點 Top 3 魚數（二級保底，門檻：>= 5 條 且 >= 2 位釣友）
--   3. 昨日最旺公開釣點與近 30 日最旺公開釣點（向後相容）
--
-- 隱私紅線：
--   - 絕不回傳任何個人座標、用戶 ID 或公開釣點外秘點資料
--   - 嚴格排除 is_test = true 與 founders_excluded 測試帳號
--   - 本腳本具冪等性，可於測試庫與正式庫重複安全執行
-- ============================================================

create or replace function public.hk_fishing_pulse()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_hk_today date := (now() at time zone 'Asia/Hong_Kong')::date;
  v_hk_yesterday date := ((now() at time zone 'Asia/Hong_Kong')::date - 1);
  v_hk_30d_start date := ((now() at time zone 'Asia/Hong_Kong')::date - 29);
  v_sample_catches_30d int := 0;
  v_sample_anglers_30d int := 0;
  v_top_species jsonb := '[]'::jsonb;
  v_sample_catches_all int := 0;
  v_sample_anglers_all int := 0;
  v_top_species_all jsonb := '[]'::jsonb;
  v_top_spots_30d jsonb := '[]'::jsonb;
  v_top_spots_all jsonb := '[]'::jsonb;
  v_hot_yesterday jsonb := null;
  v_hot_30d jsonb := null;
begin
  -- 1a. 全港過去 30 日非測試實釣總量與 Top 3 魚種
  with valid_30d as (
    select
      c.user_id,
      btrim(c.species) as species
    from public.catches c
    where c.user_id is not null
      and c.date between v_hk_30d_start and v_hk_today
      and coalesce(c.is_test, false) = false
      and c.species is not null
      and btrim(c.species) not in ('', '其他', '待補魚種')
      and not exists (
        select 1 from public.founders_excluded fx where fx.user_id = c.user_id
      )
  ),
  totals as (
    select
      count(*)::int as total_catches,
      count(distinct user_id)::int as distinct_anglers
    from valid_30d
  ),
  ranked as (
    select
      species,
      count(*)::int as cnt,
      row_number() over (order by count(*) desc, species asc) as rn
    from valid_30d
    group by species
  )
  select
    coalesce((select total_catches from totals), 0),
    coalesce((select distinct_anglers from totals), 0),
    case
      when coalesce((select total_catches from totals), 0) >= 10
       and coalesce((select distinct_anglers from totals), 0) >= 3
      then coalesce((
        select jsonb_agg(
          jsonb_build_object(
            'species', r.species,
            'count', r.cnt,
            'share_pct', greatest(1, round((r.cnt::numeric * 100.0) / nullif((select total_catches from totals), 0))::int)
          )
          order by r.rn asc
        )
        from ranked r
        where r.rn <= 3
      ), '[]'::jsonb)
      else '[]'::jsonb
    end
  into v_sample_catches_30d, v_sample_anglers_30d, v_top_species;

  -- 1b. 釣港歷史累積非測試實釣總量與 Top 3 魚種（二級保底）
  with valid_all as (
    select
      c.user_id,
      btrim(c.species) as species
    from public.catches c
    where c.user_id is not null
      and coalesce(c.is_test, false) = false
      and c.species is not null
      and btrim(c.species) not in ('', '其他', '待補魚種')
      and not exists (
        select 1 from public.founders_excluded fx where fx.user_id = c.user_id
      )
  ),
  totals_all as (
    select
      count(*)::int as total_catches,
      count(distinct user_id)::int as distinct_anglers
    from valid_all
  ),
  ranked_all as (
    select
      species,
      count(*)::int as cnt,
      row_number() over (order by count(*) desc, species asc) as rn
    from valid_all
    group by species
  )
  select
    coalesce((select total_catches from totals_all), 0),
    coalesce((select distinct_anglers from totals_all), 0),
    case
      when coalesce((select total_catches from totals_all), 0) >= 10
       and coalesce((select distinct_anglers from totals_all), 0) >= 3
      then coalesce((
        select jsonb_agg(
          jsonb_build_object(
            'species', r.species,
            'count', r.cnt,
            'share_pct', greatest(1, round((r.cnt::numeric * 100.0) / nullif((select total_catches from totals_all), 0))::int)
          )
          order by r.rn asc
        )
        from ranked_all r
        where r.rn <= 3
      ), '[]'::jsonb)
      else '[]'::jsonb
    end
  into v_sample_catches_all, v_sample_anglers_all, v_top_species_all;

  -- 2. 公開釣點統計（只計 public_spots 上架釣點）
  if to_regclass('public.public_spots') is not null then
    -- 2a. 昨日最旺公開釣點（門檻：>= 5 條 且 >= 2 位釣友）
    with y_matches as (
      select
        s.slug,
        s.name_zh,
        c.user_id
      from public.public_spots s
      join public.catches c
        on s.is_active = true
       and c.user_id is not null
       and c.date = v_hk_yesterday
       and c.latitude is not null
       and c.longitude is not null
       and coalesce(c.is_test, false) = false
       and c.latitude between (s.lat - (s.radius_m / 111000.0)) and (s.lat + (s.radius_m / 111000.0))
       and c.longitude between (s.lng - (s.radius_m / 102000.0)) and (s.lng + (s.radius_m / 102000.0))
       and public.haversine_meters(s.lat, s.lng, c.latitude, c.longitude) <= s.radius_m
      where not exists (
        select 1 from public.founders_excluded fx where fx.user_id = c.user_id
      )
    ),
    y_agg as (
      select
        slug,
        name_zh,
        count(*)::int as catch_count,
        count(distinct user_id)::int as angler_count
      from y_matches
      group by slug, name_zh
      having count(*) >= 5 and count(distinct user_id) >= 2
      order by count(*) desc, count(distinct user_id) desc, slug asc
      limit 1
    )
    select jsonb_build_object(
      'slug', slug,
      'name_zh', name_zh,
      'catch_count', catch_count,
      'angler_count', angler_count
    )
    into v_hot_yesterday
    from y_agg;

    -- 2b. 近 30 日熱門公開釣點 Top 3 魚數（門檻：每點 >= 5 條 且 >= 2 位釣友）＋向後相容 hot_spot_30d
    with m_matches as (
      select
        s.slug,
        s.name_zh,
        c.user_id,
        nullif(btrim(c.species), '') as species
      from public.public_spots s
      join public.catches c
        on s.is_active = true
       and c.user_id is not null
       and c.date between v_hk_30d_start and v_hk_today
       and c.latitude is not null
       and c.longitude is not null
       and coalesce(c.is_test, false) = false
       and c.latitude between (s.lat - (s.radius_m / 111000.0)) and (s.lat + (s.radius_m / 111000.0))
       and c.longitude between (s.lng - (s.radius_m / 102000.0)) and (s.lng + (s.radius_m / 102000.0))
       and public.haversine_meters(s.lat, s.lng, c.latitude, c.longitude) <= s.radius_m
      where not exists (
        select 1 from public.founders_excluded fx where fx.user_id = c.user_id
      )
    ),
    m_ranked as (
      select
        slug,
        name_zh,
        count(*)::int as catch_count,
        count(distinct user_id)::int as angler_count,
        row_number() over (order by count(*) desc, count(distinct user_id) desc, slug asc) as rn
      from m_matches
      group by slug, name_zh
      having count(*) >= 5 and count(distinct user_id) >= 2
    ),
    m_top_sp as (
      select
        slug,
        species,
        row_number() over (partition by slug order by count(*) desc, species asc) as sp_rn
      from m_matches
      where species is not null and species not in ('其他', '待補魚種')
      group by slug, species
    )
    select
      coalesce((
        select jsonb_agg(
          jsonb_build_object(
            'slug', r.slug,
            'name_zh', r.name_zh,
            'catch_count', r.catch_count,
            'angler_count', r.angler_count,
            'top_species', coalesce((
              select jsonb_agg(sp.species order by sp.sp_rn asc)
              from m_top_sp sp
              where sp.slug = r.slug and sp.sp_rn <= 2
            ), '[]'::jsonb)
          )
          order by r.rn asc
        )
        from m_ranked r
        where r.rn <= 3
      ), '[]'::jsonb),
      (
        select jsonb_build_object(
          'slug', r.slug,
          'name_zh', r.name_zh,
          'catch_count', r.catch_count,
          'angler_count', r.angler_count
        )
        from m_ranked r
        where r.catch_count >= 10 and r.angler_count >= 3
        order by r.rn asc
        limit 1
      )
    into v_top_spots_30d, v_hot_30d;

    -- 2c. 釣港歷史累積熱門公開釣點 Top 3 魚數（二級保底，門檻：每點 >= 5 條 且 >= 2 位釣友）
    with a_matches as (
      select
        s.slug,
        s.name_zh,
        c.user_id,
        nullif(btrim(c.species), '') as species
      from public.public_spots s
      join public.catches c
        on s.is_active = true
       and c.user_id is not null
       and c.latitude is not null
       and c.longitude is not null
       and coalesce(c.is_test, false) = false
       and c.latitude between (s.lat - (s.radius_m / 111000.0)) and (s.lat + (s.radius_m / 111000.0))
       and c.longitude between (s.lng - (s.radius_m / 102000.0)) and (s.lng + (s.radius_m / 102000.0))
       and public.haversine_meters(s.lat, s.lng, c.latitude, c.longitude) <= s.radius_m
      where not exists (
        select 1 from public.founders_excluded fx where fx.user_id = c.user_id
      )
    ),
    a_ranked as (
      select
        slug,
        name_zh,
        count(*)::int as catch_count,
        count(distinct user_id)::int as angler_count,
        row_number() over (order by count(*) desc, count(distinct user_id) desc, slug asc) as rn
      from a_matches
      group by slug, name_zh
      having count(*) >= 5 and count(distinct user_id) >= 2
    ),
    a_top_sp as (
      select
        slug,
        species,
        row_number() over (partition by slug order by count(*) desc, species asc) as sp_rn
      from a_matches
      where species is not null and species not in ('其他', '待補魚種')
      group by slug, species
    )
    select coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'slug', r.slug,
          'name_zh', r.name_zh,
          'catch_count', r.catch_count,
          'angler_count', r.angler_count,
          'top_species', coalesce((
            select jsonb_agg(sp.species order by sp.sp_rn asc)
            from a_top_sp sp
            where sp.slug = r.slug and sp.sp_rn <= 2
          ), '[]'::jsonb)
        )
        order by r.rn asc
      )
      from a_ranked r
      where r.rn <= 3
    ), '[]'::jsonb)
    into v_top_spots_all;
  end if;

  return jsonb_build_object(
    'hk_date', to_char(v_hk_today, 'YYYY-MM-DD'),
    'top_species_unlocked', (v_sample_catches_30d >= 10 and v_sample_anglers_30d >= 3),
    'sample_catches_30d', v_sample_catches_30d,
    'sample_anglers_30d', v_sample_anglers_30d,
    'top_species_30d', v_top_species,
    'all_time_species_unlocked', (v_sample_catches_all >= 10 and v_sample_anglers_all >= 3),
    'sample_catches_all_time', v_sample_catches_all,
    'sample_anglers_all_time', v_sample_anglers_all,
    'top_species_all_time', v_top_species_all,
    'top_spots_30d', v_top_spots_30d,
    'top_spots_all_time', v_top_spots_all,
    'hot_spot_yesterday', v_hot_yesterday,
    'hot_spot_30d', v_hot_30d
  );
end;
$$;

grant execute on function public.hk_fishing_pulse() to anon, authenticated;
