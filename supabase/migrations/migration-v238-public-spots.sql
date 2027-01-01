-- ============================================================
-- migration-v238-public-spots.sql
-- V1.9 釣點地圖大改版：
--   1. public.public_spots（香港公開合法釣點清單與設施資料，後台可即時上下架／編輯）
--   2. public.public_spots_with_stats()（公開唯讀 RPC，匿名聚合公點半徑內非測試魚獲 Top 3；
--      嚴格私隱門檻：單點 >= 10 條魚獲 且 >= 3 位不同釣友先解鎖；絕不外洩單筆紀錄或私人秘點）
--   3. 管理員 CRUD RPC：admin_public_spot_list / admin_public_spot_save /
--      admin_public_spot_toggle / admin_public_spot_delete
--   4. 種子資料：第一批 30 個香港公開釣點（含 3 大康文署官方釣魚區）
--
-- 可重複執行（idempotent）。回滾請執行 rollback-v238-public-spots.sql。
-- ============================================================

begin;

create table if not exists public.public_spots (
  id uuid primary key default gen_random_uuid(),
  slug text unique not null,
  name_zh text not null,
  district text not null,
  region text not null check (region in ('hk_island','kowloon','nt_east','nt_west','islands')),
  spot_type text not null check (spot_type in ('official_zone','pier','promenade','breakwater','shore')),
  lat double precision not null check (lat between 22.10 and 22.60),
  lng double precision not null check (lng between 113.80 and 114.50),
  radius_m integer not null default 400 check (radius_m between 100 and 1500),
  beginner_friendly boolean not null default false,
  has_toilet boolean not null default false,
  toilet_note text not null default '',
  has_lighting boolean not null default false,
  lighting_note text not null default '',
  has_parking boolean not null default false,
  parking_note text not null default '',
  transport_zh text not null default '',
  supplies_zh text not null default '',
  safety_note_zh text not null default '',
  typical_species text[] not null default '{}',
  toxic_species text[] not null default '{}',
  nearest_tide_station text not null default 'QUB',
  verified_at date not null default current_date,
  is_active boolean not null default true,
  sort_order integer not null default 100,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists public_spots_active_sort_idx
  on public.public_spots (is_active, sort_order asc, name_zh asc);

create index if not exists public_spots_region_idx
  on public.public_spots (region);

alter table public.public_spots enable row level security;
revoke all on table public.public_spots from public, anon, authenticated;

drop policy if exists "public read active spots" on public.public_spots;
create policy "public read active spots"
  on public.public_spots for select
  to anon, authenticated
  using (is_active = true);

grant select on table public.public_spots to anon, authenticated;

-- 輔助：兩經緯度間 Haversine 距離（米）
create or replace function public.haversine_meters(
  lat1 double precision,
  lng1 double precision,
  lat2 double precision,
  lng2 double precision
)
returns double precision
language sql
immutable
strict
as $$
  select 6371000.0 * 2.0 * asin(
    least(1.0, sqrt(
      power(sin(radians(lat2 - lat1) / 2.0), 2) +
      cos(radians(lat1)) * cos(radians(lat2)) *
      power(sin(radians(lng2 - lng1) / 2.0), 2)
    ))
  );
$$;

-- ============================================================
-- 公開 RPC：取得所有上架公點 + 匿名實釣 Top 3（門檻：>=10 條 且 >=3 位釣友）
-- 絕不回傳任何個人座標、單筆魚獲或公點外秘點資料
-- ============================================================
create or replace function public.public_spots_with_stats()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_result jsonb;
begin
  with active_spots as (
    select *
    from public.public_spots
    where is_active = true
  ),
  matched_catches as (
    select
      s.id as spot_id,
      c.user_id,
      btrim(c.species) as species
    from active_spots s
    join public.catches c
      on c.user_id is not null
     and c.latitude is not null
     and c.longitude is not null
     and coalesce(c.is_test, false) = false
     and c.species is not null
     and btrim(c.species) not in ('', '其他', '待補魚種')
     and c.latitude between (s.lat - (s.radius_m / 111000.0)) and (s.lat + (s.radius_m / 111000.0))
     and c.longitude between (s.lng - (s.radius_m / 102000.0)) and (s.lng + (s.radius_m / 102000.0))
     and public.haversine_meters(s.lat, s.lng, c.latitude, c.longitude) <= s.radius_m
    where not exists (
      select 1 from public.founders_excluded fx where fx.user_id = c.user_id
    )
  ),
  spot_totals as (
    select
      spot_id,
      count(*)::int as total_catches,
      count(distinct user_id)::int as distinct_anglers
    from matched_catches
    group by spot_id
  ),
  species_ranked as (
    select
      mc.spot_id,
      mc.species,
      count(*)::int as cnt,
      row_number() over (partition by mc.spot_id order by count(*) desc, mc.species asc) as rn
    from matched_catches mc
    group by mc.spot_id, mc.species
  ),
  spot_top3 as (
    select
      sr.spot_id,
      jsonb_agg(
        jsonb_build_object(
          'species', sr.species,
          'share_pct', greatest(1, round((sr.cnt::numeric * 100.0) / nullif(st.total_catches, 0))::int)
        )
        order by sr.rn asc
      ) as top_species
    from species_ranked sr
    join spot_totals st on st.spot_id = sr.spot_id
    where sr.rn <= 3
      and st.total_catches >= 10
      and st.distinct_anglers >= 3
    group by sr.spot_id
  )
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id', s.id,
      'slug', s.slug,
      'name_zh', s.name_zh,
      'district', s.district,
      'region', s.region,
      'spot_type', s.spot_type,
      'lat', s.lat,
      'lng', s.lng,
      'radius_m', s.radius_m,
      'beginner_friendly', s.beginner_friendly,
      'has_toilet', s.has_toilet,
      'toilet_note', s.toilet_note,
      'has_lighting', s.has_lighting,
      'lighting_note', s.lighting_note,
      'has_parking', s.has_parking,
      'parking_note', s.parking_note,
      'transport_zh', s.transport_zh,
      'supplies_zh', s.supplies_zh,
      'safety_note_zh', s.safety_note_zh,
      'typical_species', to_jsonb(s.typical_species),
      'toxic_species', to_jsonb(s.toxic_species),
      'nearest_tide_station', s.nearest_tide_station,
      'verified_at', to_char(s.verified_at, 'YYYY-MM-DD'),
      'sort_order', s.sort_order,
      'stats_unlocked', (coalesce(st.total_catches, 0) >= 10 and coalesce(st.distinct_anglers, 0) >= 3),
      'sample_catches', case when coalesce(st.total_catches, 0) >= 10 and coalesce(st.distinct_anglers, 0) >= 3 then st.total_catches else 0 end,
      'top_species', coalesce(t3.top_species, '[]'::jsonb)
    )
    order by s.sort_order asc, s.name_zh asc
  ), '[]'::jsonb)
  into v_result
  from active_spots s
  left join spot_totals st on st.spot_id = s.id
  left join spot_top3 t3 on t3.spot_id = s.id;

  return v_result;
end;
$$;

revoke all on function public.public_spots_with_stats() from public;
grant execute on function public.public_spots_with_stats() to anon, authenticated;

-- ============================================================
-- 管理員 RPC：列表（含未上架與實際累計進度）、新增／更新、切換上下架、刪除
-- ============================================================
create or replace function public.admin_public_spot_list()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_result jsonb;
begin
  if not public.is_admin() then
    raise exception 'forbidden';
  end if;

  with matched_catches as (
    select
      s.id as spot_id,
      c.user_id,
      btrim(c.species) as species
    from public.public_spots s
    join public.catches c
      on c.user_id is not null
     and c.latitude is not null
     and c.longitude is not null
     and coalesce(c.is_test, false) = false
     and c.species is not null
     and btrim(c.species) not in ('', '其他', '待補魚種')
     and c.latitude between (s.lat - (s.radius_m / 111000.0)) and (s.lat + (s.radius_m / 111000.0))
     and c.longitude between (s.lng - (s.radius_m / 102000.0)) and (s.lng + (s.radius_m / 102000.0))
     and public.haversine_meters(s.lat, s.lng, c.latitude, c.longitude) <= s.radius_m
    where not exists (
      select 1 from public.founders_excluded fx where fx.user_id = c.user_id
    )
  ),
  spot_totals as (
    select
      spot_id,
      count(*)::int as total_catches,
      count(distinct user_id)::int as distinct_anglers
    from matched_catches
    group by spot_id
  )
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id', s.id,
      'slug', s.slug,
      'name_zh', s.name_zh,
      'district', s.district,
      'region', s.region,
      'spot_type', s.spot_type,
      'lat', s.lat,
      'lng', s.lng,
      'radius_m', s.radius_m,
      'beginner_friendly', s.beginner_friendly,
      'has_toilet', s.has_toilet,
      'toilet_note', s.toilet_note,
      'has_lighting', s.has_lighting,
      'lighting_note', s.lighting_note,
      'has_parking', s.has_parking,
      'parking_note', s.parking_note,
      'transport_zh', s.transport_zh,
      'supplies_zh', s.supplies_zh,
      'safety_note_zh', s.safety_note_zh,
      'typical_species', to_jsonb(s.typical_species),
      'toxic_species', to_jsonb(s.toxic_species),
      'nearest_tide_station', s.nearest_tide_station,
      'verified_at', to_char(s.verified_at, 'YYYY-MM-DD'),
      'is_active', s.is_active,
      'sort_order', s.sort_order,
      'total_catches', coalesce(st.total_catches, 0),
      'distinct_anglers', coalesce(st.distinct_anglers, 0),
      'stats_unlocked', (coalesce(st.total_catches, 0) >= 10 and coalesce(st.distinct_anglers, 0) >= 3),
      'updated_at', s.updated_at
    )
    order by s.is_active desc, s.sort_order asc, s.name_zh asc
  ), '[]'::jsonb)
  into v_result
  from public.public_spots s
  left join spot_totals st on st.spot_id = s.id;

  return v_result;
end;
$$;

revoke all on function public.admin_public_spot_list() from public, anon;
grant execute on function public.admin_public_spot_list() to authenticated;

create or replace function public.admin_public_spot_save(p_spot jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid := nullif(btrim(coalesce(p_spot->>'id', '')), '')::uuid;
  v_slug text := lower(btrim(coalesce(p_spot->>'slug', '')));
  v_name text := btrim(coalesce(p_spot->>'name_zh', ''));
  v_district text := btrim(coalesce(p_spot->>'district', ''));
  v_region text := btrim(coalesce(p_spot->>'region', 'hk_island'));
  v_type text := btrim(coalesce(p_spot->>'spot_type', 'pier'));
  v_lat double precision := (p_spot->>'lat')::double precision;
  v_lng double precision := (p_spot->>'lng')::double precision;
  v_radius int := coalesce(nullif(p_spot->>'radius_m', '')::int, 400);
  v_typical text[] := coalesce(array(select btrim(x) from jsonb_array_elements_text(coalesce(p_spot->'typical_species', '[]'::jsonb)) as x where btrim(x) <> ''), '{}');
  v_toxic text[] := coalesce(array(select btrim(x) from jsonb_array_elements_text(coalesce(p_spot->'toxic_species', '[]'::jsonb)) as x where btrim(x) <> ''), '{}');
  v_verified date := coalesce(nullif(btrim(coalesce(p_spot->>'verified_at', '')), '')::date, current_date);
  v_saved public.public_spots%rowtype;
begin
  if not public.is_admin() then
    raise exception 'forbidden';
  end if;
  if v_name = '' or v_district = '' then
    raise exception '名稱與地區不能為空';
  end if;
  if v_slug = '' then
    v_slug := 'spot-' || substr(md5(v_name || now()::text), 1, 10);
  end if;

  if v_id is not null then
    update public.public_spots
    set slug = v_slug,
        name_zh = v_name,
        district = v_district,
        region = v_region,
        spot_type = v_type,
        lat = v_lat,
        lng = v_lng,
        radius_m = v_radius,
        beginner_friendly = coalesce((p_spot->>'beginner_friendly')::boolean, false),
        has_toilet = coalesce((p_spot->>'has_toilet')::boolean, false),
        toilet_note = coalesce(p_spot->>'toilet_note', ''),
        has_lighting = coalesce((p_spot->>'has_lighting')::boolean, false),
        lighting_note = coalesce(p_spot->>'lighting_note', ''),
        has_parking = coalesce((p_spot->>'has_parking')::boolean, false),
        parking_note = coalesce(p_spot->>'parking_note', ''),
        transport_zh = coalesce(p_spot->>'transport_zh', ''),
        supplies_zh = coalesce(p_spot->>'supplies_zh', ''),
        safety_note_zh = coalesce(p_spot->>'safety_note_zh', ''),
        typical_species = v_typical,
        toxic_species = v_toxic,
        nearest_tide_station = coalesce(nullif(btrim(coalesce(p_spot->>'nearest_tide_station', '')), ''), 'QUB'),
        verified_at = v_verified,
        is_active = coalesce((p_spot->>'is_active')::boolean, true),
        sort_order = coalesce(nullif(p_spot->>'sort_order', '')::int, 100),
        updated_at = now()
    where id = v_id
    returning * into v_saved;
  else
    insert into public.public_spots (
      slug, name_zh, district, region, spot_type, lat, lng, radius_m,
      beginner_friendly, has_toilet, toilet_note, has_lighting, lighting_note,
      has_parking, parking_note, transport_zh, supplies_zh, safety_note_zh,
      typical_species, toxic_species, nearest_tide_station, verified_at, is_active, sort_order
    ) values (
      v_slug, v_name, v_district, v_region, v_type, v_lat, v_lng, v_radius,
      coalesce((p_spot->>'beginner_friendly')::boolean, false),
      coalesce((p_spot->>'has_toilet')::boolean, false),
      coalesce(p_spot->>'toilet_note', ''),
      coalesce((p_spot->>'has_lighting')::boolean, false),
      coalesce(p_spot->>'lighting_note', ''),
      coalesce((p_spot->>'has_parking')::boolean, false),
      coalesce(p_spot->>'parking_note', ''),
      coalesce(p_spot->>'transport_zh', ''),
      coalesce(p_spot->>'supplies_zh', ''),
      coalesce(p_spot->>'safety_note_zh', ''),
      v_typical, v_toxic,
      coalesce(nullif(btrim(coalesce(p_spot->>'nearest_tide_station', '')), ''), 'QUB'),
      v_verified,
      coalesce((p_spot->>'is_active')::boolean, true),
      coalesce(nullif(p_spot->>'sort_order', '')::int, 100)
    )
    on conflict (slug) do update set
      name_zh = excluded.name_zh,
      district = excluded.district,
      region = excluded.region,
      spot_type = excluded.spot_type,
      lat = excluded.lat,
      lng = excluded.lng,
      radius_m = excluded.radius_m,
      beginner_friendly = excluded.beginner_friendly,
      has_toilet = excluded.has_toilet,
      toilet_note = excluded.toilet_note,
      has_lighting = excluded.has_lighting,
      lighting_note = excluded.lighting_note,
      has_parking = excluded.has_parking,
      parking_note = excluded.parking_note,
      transport_zh = excluded.transport_zh,
      supplies_zh = excluded.supplies_zh,
      safety_note_zh = excluded.safety_note_zh,
      typical_species = excluded.typical_species,
      toxic_species = excluded.toxic_species,
      nearest_tide_station = excluded.nearest_tide_station,
      verified_at = excluded.verified_at,
      is_active = excluded.is_active,
      sort_order = excluded.sort_order,
      updated_at = now()
    returning * into v_saved;
  end if;

  return to_jsonb(v_saved);
end;
$$;

revoke all on function public.admin_public_spot_save(jsonb) from public, anon;
grant execute on function public.admin_public_spot_save(jsonb) to authenticated;

create or replace function public.admin_public_spot_toggle(p_id uuid, p_is_active boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_admin() then
    raise exception 'forbidden';
  end if;
  update public.public_spots
  set is_active = coalesce(p_is_active, true), updated_at = now()
  where id = p_id;
end;
$$;

revoke all on function public.admin_public_spot_toggle(uuid, boolean) from public, anon;
grant execute on function public.admin_public_spot_toggle(uuid, boolean) to authenticated;

create or replace function public.admin_public_spot_delete(p_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_admin() then
    raise exception 'forbidden';
  end if;
  delete from public.public_spots where id = p_id;
end;
$$;

revoke all on function public.admin_public_spot_delete(uuid) from public, anon;
grant execute on function public.admin_public_spot_delete(uuid) to authenticated;

-- ============================================================
-- Seed：第一批 30 個香港公開釣點（含康文署 3 大官方釣魚區）
-- ============================================================
insert into public.public_spots (
  slug, name_zh, district, region, spot_type, lat, lng, radius_m,
  beginner_friendly, has_toilet, toilet_note, has_lighting, lighting_note,
  has_parking, parking_note, transport_zh, supplies_zh, safety_note_zh,
  typical_species, toxic_species, nearest_tide_station, verified_at, sort_order
) values
  -- 1-3: 康文署官方公眾釣魚區
  ('central-promenade-zone', '中環海濱長廊釣魚區（9/10號碼頭）', '中西區', 'hk_island', 'official_zone', 22.2869, 114.1616, 350, true, true, '海濱長廊公廁（步行約2分鐘）', true, '海濱路燈充足，適合夜釣', false, '附近商場時租停車場較貴', '港鐵中環站 A 出口／香港站步行約 8–10 分鐘，或乘天星小輪', '碼頭一帶有多間便利店、飲品機及食肆', '康文署官方指定釣魚區；請留意行人通道、切勿妨礙碼頭上落客，並自行清理魚絲雜物。', array['黃腳鱲','泥鯭','細鱗','釘公'], array['泥鯭','石狗公'], 'QUB', '2027-01-01', 10),
  ('tsuen-wan-park-zone', '荃灣海濱公園釣魚區', '荃灣區', 'nt_west', 'official_zone', 22.3627, 114.1112, 400, true, true, '荃灣公園及海濱洗手間（步行約2分鐘）', true, '海濱長廊燈光充足', true, '海之戀／如心廣場／荃灣公園周邊停車場', '港鐵荃灣西站 D 出口步行約 8 分鐘；多條巴士直達海濱', '鄰近大型商場、超市及便利店，荃灣市中心有漁具店', '康文署官方指定釣魚區；請遵守現場告示於劃定範圍內垂釣，注意緩跑人士。', array['黃腳鱲','烏頭','沙鑽','連米'], array['泥鯭','金鼓'], 'KCQ', '2027-01-01', 20),
  ('pak-shek-kok-zone', '白石角海濱長廊釣魚區（大埔）', '大埔區', 'nt_east', 'official_zone', 22.4316, 114.2055, 450, true, true, '海濱公廁及科學園洗手間', true, '海濱長廊有路燈', true, '科學園及白石角周邊時租停車場', '巴士 272K / 74D / 272A 科學園站落車步行約 5 分鐘', '科學園內有便利店、食肆及飲品機', '康文署官方指定釣魚區；單車徑人車較多，拋投前請留意後方，風大時注意浪花。', array['烏頭','泥鯭','黃腳鱲','釘公'], array['泥鯭','坑鰜'], 'TPK', '2027-01-01', 30),

  -- 4-9: 港島
  ('siu-sai-wan-promenade', '小西灣海濱花園海傍', '東區', 'hk_island', 'promenade', 22.2654, 114.2512, 400, true, true, '海濱花園洗手間及藍灣廣場', true, '海濱路燈充足', true, '藍灣廣場停車場', '巴士 8P / 82 / 85 藍灣半島總站步行 3 分鐘', '藍灣廣場有超市、便利店及餐廳', '海面開揚水流較急，東北季候風時風浪偏大，請靠欄杆內側垂釣。', array['泥鯭','黃腳鱲','石狗公','雞魚'], array['泥鯭','石狗公'], 'QUB', '2027-01-01', 40),
  ('heng-fa-chuen-promenade', '杏花邨海濱長廊', '東區', 'hk_island', 'promenade', 22.2779, 114.2414, 400, true, true, '杏花新城商場洗手間（步行約5分鐘）', true, '海濱燈光充足', true, '杏花新城時租停車場', '港鐵杏花邨站 A 出口經商場步行約 5 分鐘', '杏花新城有超市、便利店及多間食肆', '東北風時岸邊容易打浪，惡劣天氣切勿走近防波堤；請保持環境清潔。', array['黃腳鱲','黑鱲','泥鯭','細鱗'], array['泥鯭','石狗公'], 'QUB', '2027-01-01', 45),
  ('belcher-bay-promenade', '卑路乍灣海濱／西環海傍', '中西區', 'hk_island', 'promenade', 22.2845, 114.1277, 400, true, true, '卑路乍灣海濱公廁', true, '海濱路燈充足', false, '區內車位較少', '港鐵堅尼地城站 C 出口步行約 6 分鐘', '堅尼地城一帶便利店、餐廳林立', '只限公眾海濱非禁釣段；避開裝卸區及遊樂設施人群，拋投留意後方行人。', array['黃腳鱲','泥鯭','石狗公','池魚'], array['泥鯭','石狗公','雞泡'], 'QUB', '2027-01-01', 50),
  ('cyberport-waterfront', '數碼港海濱公園岸邊', '南區', 'hk_island', 'promenade', 22.2590, 114.1292, 400, true, true, '數碼港商場洗手間（步行約4分鐘）', true, '公園主徑有燈，岸邊偏柔和', true, '數碼港商場停車場', '巴士 30X / 73 / 107P 或小巴 69X 數碼港落車步行 5 分鐘', '數碼港商場有超市、便利店及餐飲', '公園草地多親子及寵物活動，切勿亂拋魚鉤或魚絲，請於岸邊安全位置垂釣。', array['沙鑽','黃腳鱲','石狗公','泥鯭'], array['泥鯭','石狗公'], 'QUB', '2027-01-01', 55),
  ('aberdeen-promenade-pier', '香港仔海濱公園／公眾碼頭', '南區', 'hk_island', 'pier', 22.2468, 114.1544, 450, true, true, '香港仔海濱公園公廁', true, '海濱及碼頭燈光充足', true, '香港仔中心及漁市場周邊時租車位', '巴士 70 / 72 / 973 / 小巴香港仔海濱落車即達', '香港仔市中心有漁具店、便利店、街市及食肆', '避風塘船隻出入頻繁，切勿喺街渡或魚船上落客泊位垂釣，留意船尾浪。', array['泥鯭','黃腳鱲','烏頭','池魚'], array['泥鯭','坑鰜','雞泡'], 'QUB', '2027-01-01', 60),
  ('stanley-blake-pier', '赤柱卜公碼頭', '南區', 'hk_island', 'pier', 22.2179, 114.2089, 350, true, true, '赤柱廣場及海濱公廁（步行約3分鐘）', true, '碼頭照明充足', true, '赤柱廣場時租停車場', '巴士 6 / 6X / 260 / 973 赤柱廣場落車步行 5 分鐘', '赤柱廣場有超市、便利店及大量食肆', '假日遊客極多，拋投務必小心；如遇船隻靠泊上落客請先收竿讓路。', array['泥鯭','雞魚','石狗公','連米'], array['泥鯭','石狗公','老虎魚'], 'QUB', '2027-01-01', 65),

  -- 10-15: 九龍
  ('kwun-tong-promenade', '觀塘海濱花園（非禁釣段）', '觀塘區', 'kowloon', 'promenade', 22.3065, 114.2212, 450, true, true, '觀塘海濱公廁（多處設有）', true, '燈光充足', true, '海濱道及周邊商廈停車場', '港鐵牛頭角站 B6 或觀塘站 B3 出口步行約 10–12 分鐘', '海濱沿途有小食亭、飲品機及鄰近工廈食肆', '請嚴格避開碼頭上落客區及有禁釣告示範圍，晚上留意跑步人士。', array['烏頭','泥鯭','黃腳鱲','釘公'], array['泥鯭','坑鰜'], 'QUB', '2027-01-01', 70),
  ('lei-yue-mun-sam-ka-tsuen', '鯉魚門三家村公眾碼頭及防波堤', '觀塘區', 'kowloon', 'breakwater', 22.2886, 114.2371, 400, true, true, '三家村公廁及海鮮街洗手間', true, '碼頭有燈，防波堤偏暗宜帶頭燈', true, '三家村一帶有少量咪錶及時租位', '港鐵油塘站 A2 出口步行約 10 分鐘，或西灣河乘渡輪直達', '三家村有士多、便利店、海鮮街及補給', '鯉魚門海峽水流急、船隻密集，防波堤石面濕滑，夜釣務必穿防滑鞋及帶頭燈。', array['黃腳鱲','黑鱲','石狗公','青斑'], array['泥鯭','石狗公','石崇'], 'QUB', '2027-01-01', 75),
  ('kai-tak-runway-park', '啟德跑道公園海濱', '九龍城區', 'kowloon', 'promenade', 22.3054, 114.2136, 450, true, true, '跑道公園公廁', true, '海濱步道燈光充足', true, '郵輪碼頭時租停車場', '巴士 5R / 22 / 小巴 86 郵輪碼頭總站步行約 5 分鐘', '補給較少，建議出發前自備飲用水與魚餌', '部分路段或因工程臨時圍封，請依現場指示於開放海濱段安全垂釣。', array['黃腳鱲','黑鱲','泥鯭','沙鑽'], array['泥鯭','金鼓'], 'QUB', '2027-01-01', 80),
  ('hung-hom-promenade', '紅磡碼頭海濱長廊', '九龍城區', 'kowloon', 'promenade', 22.3005, 114.1886, 400, true, true, '紅磡海濱公廁及黃埔商場', true, '燈光充足', true, '海濱廣場及黃埔花園停車場', '港鐵黃埔站 C2 出口步行約 6 分鐘，或北角乘渡輪至紅磡碼頭', '附近黃埔及紅磡有多間便利店、食肆及漁具店', '避開渡輪泊位及上落客區，岸邊欄杆高，建議帶較長撈箕。', array['黃腳鱲','泥鯭','細鱗','烏頭'], array['泥鯭','石狗公'], 'QUB', '2027-01-01', 85),
  ('tst-east-promenade', '尖東／紅磡繞道海濱長廊', '油尖旺區', 'kowloon', 'promenade', 22.2974, 114.1797, 400, true, true, '尖東海濱公廁（步行約4分鐘）', true, '維港夜景燈光充足', true, '尖東商廈時租停車場', '港鐵紅磡站或尖東站步行約 8 分鐘', '尖東一帶便利店及食肆齊全', '只限非星光大道禁釣段（往紅磡方向海濱長廊），注意行人及保持清潔。', array['黃腳鱲','黑鱲','泥鯭','石狗公'], array['泥鯭','石狗公'], 'QUB', '2027-01-01', 90),
  ('cheung-sha-wan-waterfront', '長沙灣／南昌海濱公眾段', '深水埗區', 'kowloon', 'promenade', 22.3267, 114.1476, 450, false, true, '海盈邨／凱樂苑及附近公園洗手間', true, '主幹道旁照明一般', true, '附近屋苑商場停車場', '港鐵南昌站 B 出口步行約 10–12 分鐘', '南昌 V Walk 商場有超市與便利店', '鄰近副食品批發市場及船渠，只限公眾海濱安全範圍，切勿翻越圍欄。', array['黃腳鱲','烏頭','盲鰽','白鱲'], array['泥鯭','金鼓','奄釘'], 'KCQ', '2027-01-01', 95),

  -- 16-22: 新界東
  ('sai-kung-public-pier', '西貢公眾碼頭及海濱', '西貢區', 'nt_east', 'pier', 22.3812, 114.2742, 400, true, true, '西貢海濱公園公廁（步行2分鐘）', true, '海濱及碼頭燈光充足', true, '西貢市中心多處時租停車場及咪錶', '巴士 92 / 299X / 792M 或小巴 1A 西貢市中心步行 3 分鐘', '西貢市中心有多間漁具店、便利店、士多及海鮮食肆', '假日街渡與艇家非常繁忙，切勿喺上落客梯台拋竿，請移步至海濱或碼頭外側安全位置。', array['泥鯭','黃腳鱲','連米','雞魚'], array['泥鯭','石狗公','雞泡'], 'SAI', '2027-01-01', 100),
  ('pak-sha-wan-pier', '白沙灣公眾碼頭', '西貢區', 'nt_east', 'pier', 22.3646, 114.2591, 350, true, true, '白沙灣公廁（碼頭旁）', true, '碼頭有基本照明', true, '白沙灣碼頭外時租車位及咪錶（假日易滿）', '巴士 92 / 小巴 1A 白沙灣站落車步行 3 分鐘', '村口有士多及少量食肆，西貢市中心有漁具店', '遊艇及小艇出入頻繁，請避開船隻航道與梯台，留意退潮露出的礁石。', array['黃腳鱲','泥鯭','沙鑽','細鱗'], array['泥鯭','石狗公','老虎魚'], 'SAI', '2027-01-01', 105),
  ('po-toi-o-pier', '清水灣布袋澳碼頭周邊', '西貢區', 'nt_east', 'pier', 22.2768, 114.2943, 350, false, true, '布袋澳村口公廁', false, '晚間較暗，夜釣須自備頭燈', true, '村口少量私人／收費車位（假日較難泊）', '專線小巴 16 號由寶琳站直達布袋澳總站', '村內有海鮮食肆及小士多，建議自備魚餌', '部分魚排與私人碼頭屬私人地方切勿擅闖，只於公眾碼頭及岸邊安全範圍作釣。', array['石狗公','青斑','泥鯭','黑鱲'], array['泥鯭','石狗公','石頭魚','坑鰜'], 'SAI', '2027-01-01', 110),
  ('tko-south-waterfront', '將軍澳海濱公園／南梯台', '西貢區', 'nt_east', 'promenade', 22.3046, 114.2595, 450, true, true, '將軍澳海濱公園公廁及周邊商場', true, '海濱路燈充足', true, '將軍澳南各商場時租停車場', '港鐵將軍澳站或調景嶺站步行約 8 分鐘', '海濱一帶便利店、餐廳、咖啡店極多', '行人及單車流量高，請使用短竿或注意後方安全，嚴守現場告示。', array['泥鯭','黃腳鱲','烏頭','沙鑽'], array['泥鯭','坑鰜','石狗公'], 'QUB', '2027-01-01', 115),
  ('ma-on-shan-wu-kai-sha', '馬鞍山海濱長廊／烏溪沙碼頭', '沙田區', 'nt_east', 'promenade', 22.4292, 114.2345, 450, true, true, '馬鞍山海濱長廊公廁', true, '長廊燈光充足，沙灘岸邊較暗', true, '馬鞍山公園及附近屋苑商場停車場', '港鐵烏溪沙站或馬鞍山站步行約 8 分鐘', '鄰近商場及便利店，補給方便', '吐露港水淺沙泥底，退潮時退水較遠；勿走入泥灘深處以免滑倒。', array['沙鑽','連米','泥鯭','黃腳鱲'], array['泥鯭','坑鰜','魔鬼魚'], 'TPK', '2027-01-01', 120),
  ('tai-mei-tuk-pier', '大美督船灣淡水湖主壩／公眾碼頭', '大埔區', 'nt_east', 'pier', 22.4694, 114.2392, 500, true, true, '大美督公廁及燒烤區洗手間', false, '主壩夜間較暗，須備頭燈', true, '大美督大型公眾停車場（假日早到較佳）', '巴士 75K / 275R 或小巴 20C 大美督總站步行 3–8 分鐘', '大美督村口有多間士多、飲品及單車店', '注意！只可於主壩「海側（吐露港）」垂釣，淡水湖一側屬水務署範圍（須持水塘釣魚牌照且有季節限制）。', array['泥鯭','沙鑽','黃腳鱲','連米'], array['泥鯭','坑鰜','雞泡'], 'TPK', '2027-01-01', 125),
  ('ma-liu-shui-pier', '馬料水公眾碼頭', '沙田區', 'nt_east', 'pier', 22.4121, 114.2121, 400, true, true, '馬料水碼頭公廁', true, '碼頭及周邊照明充足', true, '科學園／大學站附近收費車位', '港鐵大學站 B 出口步行約 10–12 分鐘，或巴士 272K', '碼頭有小賣亭及飲品機，建議自備魚餌', '周末前往塔門／東平洲渡輪班次多，請遠離上落客登船位，切勿阻礙乘客。', array['泥鯭','烏頭','黃腳鱲','釘公'], array['泥鯭','坑鰜'], 'TPK', '2027-01-01', 130),

  -- 23-26: 新界西
  ('tsing-lung-tau-pier', '青龍頭碼頭／浪翠園海傍', '荃灣區', 'nt_west', 'pier', 22.3612, 114.0487, 400, false, true, '青龍頭村口及附近商場洗手間', true, '碼頭基本照明，礁岸偏暗', true, '豪景花園商場時租位及少量路邊位', '巴士 52X / 53 / 234A / 小巴 96 青龍頭站落車步行 4 分鐘', '豪景花園商場有超市、便利店及餐廳', '面向馬灣海峽流水極急、貨船經常見大湧浪，切勿站於過低濕滑石面。', array['黃腳鱲','黑鱲','石狗公','細鱗'], array['泥鯭','石狗公','金鼓'], 'KCQ', '2027-01-01', 135),
  ('sam-shing-pier', '屯門三聖墟海濱／公眾碼頭', '屯門區', 'nt_west', 'pier', 22.3788, 113.9778, 400, true, true, '三聖墟公廁及商場洗手間', true, '海濱及碼頭燈光充足', true, '三聖邨及海鮮街周邊停車場', '輕鐵三聖總站步行 3 分鐘，或巴士 52X / 53 / 61M', '三聖海鮮街有漁具檔、蝦蟹活餌、便利店及食肆', '避風塘內船隻來往頻繁，請於公眾碼頭外側及安全海濱位作釣。', array['泥鯭','黃腳鱲','烏頭','沙鑽'], array['泥鯭','金鼓','奄釘'], 'CHK', '2027-01-01', 140),
  ('butterfly-bay-promenade', '屯門蝴蝶灣海濱長廊／碼頭周邊', '屯門區', 'nt_west', 'promenade', 22.3728, 113.9606, 450, true, true, '蝴蝶灣公園及泳灘公廁', true, '長廊路燈充足', true, '蝴蝶灣公園公眾停車場', '輕鐵美樂站／屯門碼頭站步行 5–8 分鐘，或巴士 59M / 59X', '屯門碼頭海趣坊有超市、便利店、餐廳及附近漁具店', '嚴禁於泳灘防鯊網內或游泳區垂釣，請只於非泳區海濱長廊及防波堤外側作釣。', array['沙鑽','連米','黃腳鱲','釘公'], array['泥鯭','金鼓','魔鬼魚'], 'CHK', '2027-01-01', 145),
  ('gold-coast-dolphin-square', '黃金海岸海豚廣場海傍', '屯門區', 'nt_west', 'breakwater', 22.3694, 113.9936, 400, true, true, '黃金海岸商場洗手間（步行3分鐘）', true, '廣場及長廊燈光充足', true, '黃金海岸商場時租停車場', '巴士 52X / 53 / K51 / 962 黃金海岸站落車步行 5 分鐘', '黃金海岸商場有超市、便利店及大量餐廳', '切勿走入泳灘或遊艇會私人區域；週末散步人多，拋竿留意安全。', array['黃腳鱲','泥鯭','沙鑽','黑鱲'], array['泥鯭','金鼓','石狗公'], 'CHK', '2027-01-01', 150),

  -- 27-30: 離島與馬灣
  ('cheung-chau-pier-breakwater', '長洲北社海傍／公眾碼頭防波堤', '離島區', 'islands', 'breakwater', 22.2121, 114.0279, 450, true, true, '長洲公廁（海傍多處設有）', true, '海傍燈光充足，防波堤較暗', false, '離島無私家車通道', '中環 5 號碼頭乘渡輪至長洲碼頭步行約 5 分鐘', '長洲市中心有漁具店、街市、便利店及大量小食店', '避開渡輪及漁船航道；防波堤斜坡青苔濕滑，留意潮位上漲。', array['泥鯭','黃腳鱲','石狗公','池魚'], array['泥鯭','石狗公','雞泡','老虎魚'], 'CCH', '2027-01-01', 155),
  ('lamma-yung-shue-wan', '南丫島榕樹灣公眾碼頭', '離島區', 'islands', 'pier', 22.2266, 114.1112, 400, true, true, '榕樹灣大街公廁（步行2分鐘）', true, '碼頭照明良好', false, '離島無私家車通道', '中環 4 號碼頭乘渡輪直達榕樹灣碼頭', '榕樹灣大街有士多、超市及多間餐廳', '只於非渡輪泊位之公眾碼頭側邊垂釣，留意尾班船時間。', array['泥鯭','石狗公','細鱗','黃腳鱲'], array['泥鯭','石狗公','石崇'], 'LAM', '2027-01-01', 160),
  ('mui-wo-pier-waterfront', '大嶼山梅窩公眾碼頭及銀礦灣海傍', '離島區', 'islands', 'pier', 22.2646, 114.0014, 450, true, true, '梅窩碼頭及熟食市場公廁', true, '碼頭及海傍燈光充足', false, '梅窩屬大嶼山封閉道路區（須持許可證）', '中環 6 號碼頭渡輪直達，或東涌站乘新大嶼山巴士 3M', '碼頭旁有超市、便利店、餐廳及漁具補給', '避開渡輪泊位及銀礦灣泳灘範圍，海傍散步單車較多請留意安全。', array['沙鑽','黃腳鱲','泥鯭','烏頭'], array['泥鯭','金鼓','坑鰜'], 'CCH', '2027-01-01', 165),
  ('ma-wan-pier-waterfront', '馬灣公眾碼頭／珀麗灣海濱', '荃灣區', 'nt_west', 'pier', 22.3497, 114.0604, 400, true, true, '馬灣公園／珀麗灣商場洗手間', true, '海濱及碼頭燈光充足', false, '馬灣屬管制區，非居民車輛不可駛入', '青衣／葵芳／荃灣乘巴士 NR330 / NR332 / NR331，或中環2號碼頭渡輪', '珀麗灣商場有超市、便利店及餐廳', '馬灣海峽流速極快、暗流強，切勿落水或走近濕滑護岸，避開泳灘區。', array['黃腳鱲','黑鱲','石狗公','紅鮋'], array['泥鯭','石狗公','雞泡'], 'KCQ', '2027-01-01', 170)
on conflict (slug) do nothing;

commit;
