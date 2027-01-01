-- 只適用於測試庫 qyijyrcbzalvqiautvjf。
-- 現行定義未能從測試庫匯出，附帶 docs/db/v230-before.sql 係 repo 基準。
-- 套用前先以檔內查詢核對測試庫定義同 rollback。

begin;

alter table public.catches alter column weight drop not null;

create or replace function public.catch_supplement_deadline(p_trip uuid, p_user uuid, p_created timestamptz)
returns timestamptz
language sql stable security definer
set search_path = public
as $$
  select greatest(p_created, (
    select least(coalesce(t.ended_at, t.started_at + interval '12 hours'), t.started_at + interval '12 hours')
      from public.fishing_trips t
     where t.id = p_trip and t.user_id = p_user
  )) + interval '5 hours';
$$;
revoke all on function public.catch_supplement_deadline(uuid, uuid, timestamptz) from public, anon;
grant execute on function public.catch_supplement_deadline(uuid, uuid, timestamptz) to authenticated;

create or replace function public.catches_lock_supplement()
returns trigger
language plpgsql security definer
set search_path = public
as $$
begin
  if auth.uid() is not null and not public.is_admin() then
    -- 關聯已有嘅魚獲唔可以轉去較新行程延長期限；FK on delete set null 照行。
    if new.trip_id is not null then
      new.trip_id := old.trip_id;
    end if;
    if now() > public.catch_supplement_deadline(old.trip_id, old.user_id, old.created_at)
       and (new.weight is distinct from old.weight
         or new.weight_kg is distinct from old.weight_kg
         or new.weight_input is distinct from old.weight_input
         or new.weight_unit is distinct from old.weight_unit
         or new.length is distinct from old.length
         or new.proof_path is distinct from old.proof_path) then
      raise exception 'supplement_window_closed';
    end if;
    if now() > old.created_at + interval '30 minutes' then
      new.photo_url := old.photo_url;
      new.photo_hash := old.photo_hash;
      new.photo_age_sec := old.photo_age_sec;
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.catches_lock_supplement() from public, anon, authenticated;

drop trigger if exists catches_b_supplement_lock on public.catches;
create trigger catches_b_supplement_lock before update on public.catches
  for each row execute function public.catches_lock_supplement();

create or replace function public.fishing_trips_lock_times()
returns trigger
language plpgsql security definer
set search_path = public
as $$
begin
  if auth.uid() is not null and not public.is_admin() then
    if tg_op = 'INSERT' then
      if new.started_at is null
         or new.started_at < now() - interval '6 hours 5 minutes'
         or new.started_at > now() + interval '5 minutes' then
        raise exception 'invalid_trip_start';
      end if;
    else
      new.started_at := old.started_at;
      if old.ended_at is not null then
        new.ended_at := old.ended_at;
      elsif new.ended_at is not null then
        new.ended_at := greatest(old.started_at,
          least(new.ended_at, now(), old.started_at + interval '12 hours'));
      end if;
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.fishing_trips_lock_times() from public, anon, authenticated;

drop trigger if exists fishing_trips_lock_times on public.fishing_trips;
create trigger fishing_trips_lock_times before insert or update on public.fishing_trips
  for each row execute function public.fishing_trips_lock_times();

-- v160：仍然保留原有上榜條件，重量可以留空。
CREATE OR REPLACE FUNCTION public.catches_set_eligibility()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
declare
  ref_date date;
  lim      numeric;
  reason   text;
begin
  -- v159：磅／尺相路徑只可以係自己嘅 catch-proof/<user_id>/ 資料夾（任何 INSERT / UPDATE 都檢查）
  if new.proof_path is not null and (
       new.user_id is null
       or new.proof_path !~ ('^' || new.user_id::text || '/[A-Za-z0-9._-]+$')
       or position('..' in new.proof_path) > 0) then
    raise exception 'invalid proof_path';
  end if;

  -- admin_excluded 只有管理員（或 SQL Editor）可以改
  if TG_OP = 'INSERT' then
    new.admin_excluded := false;
  elsif auth.uid() is not null and not public.is_admin() then
    new.admin_excluded := old.admin_excluded;
  end if;

  -- v160：is_test 只有管理員（或 SQL Editor）可以設／改；普通用戶試圖設就報錯
  if auth.uid() is not null and not public.is_admin() then
    if (TG_OP = 'INSERT' and new.is_test)
       or (TG_OP = 'UPDATE' and new.is_test is distinct from old.is_test) then
      raise exception 'forbidden: is_test';
    end if;
  end if;

  -- UPDATE：只有關鍵欄位改變先重新判定，否則保留原判定（防止用戶自行改 verified / eligible）
  if TG_OP = 'UPDATE' then
    if new.photo_url is not distinct from old.photo_url
       and new.photo_age_sec is not distinct from old.photo_age_sec
       and new.latitude is not distinct from old.latitude
       and new.longitude is not distinct from old.longitude
       and new.date is not distinct from old.date
       and new.species is not distinct from old.species
       and new.weight_kg is not distinct from old.weight_kg
       and new.photo_hash is not distinct from old.photo_hash
       and new.admin_excluded is not distinct from old.admin_excluded
       and new.is_test is not distinct from old.is_test
       and new.user_id is not distinct from old.user_id then
      new.leaderboard_eligible := old.leaderboard_eligible;
      new.ineligible_reason    := old.ineligible_reason;
      new.verified             := old.verified;
      return new;
    end if;
    ref_date := (old.created_at at time zone 'Asia/Hong_Kong')::date;   -- 以建立當日計，避免日子過咗先失效
  else
    ref_date := (now() at time zone 'Asia/Hong_Kong')::date;
  end if;

  if new.admin_excluded then
    reason := 'admin_excluded';
  elsif new.user_id is null then
    reason := 'demo';
  elsif new.photo_url is null or new.photo_url = '' then
    reason := 'no_photo';
  elsif position('/catch-photos/' || new.user_id::text || '/' in new.photo_url) = 0 then
    reason := 'photo_invalid';
  elsif new.photo_hash is null or new.photo_hash = '' then
    reason := 'photo_invalid';
  elsif exists (select 1 from public.catches o
                 where o.photo_hash = new.photo_hash and o.id is distinct from new.id) then
    reason := 'photo_duplicate';
  elsif new.photo_age_sec is null or new.photo_age_sec > 1800 or new.photo_age_sec < -60 then
    reason := 'photo_not_fresh';
  elsif not new.is_test and (new.latitude is null or new.longitude is null) then   -- v160：測試魚獲略過
    reason := 'no_gps';
  elsif not new.is_test and not (new.latitude between 22.15 and 22.56 and new.longitude between 113.85 and 114.45) then
    reason := 'outside_hk';
  elsif new.date > ref_date then
    reason := 'date_future';
  elsif new.date < ref_date - 7 then
    reason := 'date_old';
  else
    select max_kg into lim from public.species_limits where species = new.species;
    if lim is null then
      reason := 'species_not_listed';
    elsif new.weight_kg <= 0 then
      reason := 'weight_invalid';                                    -- v159：0 或負數重量唔計
    end if;
    -- v159：超過 species_limits.max_kg 唔再自動拒絕，只喺後台審核清單標記「超重」
  end if;

  new.leaderboard_eligible := (reason is null);
  new.ineligible_reason    := reason;
  new.verified             := (reason is null);
  return new;
end;
$$;

CREATE OR REPLACE FUNCTION public.lb_weight_cand()
 RETURNS TABLE(id uuid, user_id uuid, species text, weight_kg numeric, date date, created_at timestamp with time zone, ok boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select c.id, c.user_id, c.species, c.weight_kg, c.date, c.created_at,
         exists (select 1 from public.lb_catch_approval a
                  where a.catch_id = c.id and a.species = c.species and a.weight_kg = c.weight_kg
                    and a.proof_path = c.proof_path and a.photo_url is not distinct from c.photo_url) as ok
    from public.catches c
   where c.leaderboard_eligible and c.user_id is not null and not public.is_banned(c.user_id)
     and c.weight_kg is not null and c.weight_kg > 0
     and c.proof_path is not null
     and (not c.is_test or public.is_admin())
     and not exists (select 1 from public.founders_excluded e where e.user_id = c.user_id);   -- v178
$function$;

CREATE OR REPLACE VIEW public.lb_countable AS
 SELECT c.id,
    c.user_id,
    c.trip_id,
    c.species,
    c.spot,
    c.weight_kg,
    c.date,
    c.created_at
   FROM (catches c
     JOIN fishing_trips t ON (((t.id = c.trip_id) AND (t.user_id = c.user_id))))
  WHERE (c.leaderboard_eligible AND (c.user_id IS NOT NULL) AND (NOT is_banned(c.user_id)) AND (c.created_at >= t.started_at) AND (c.created_at <= least(coalesce(t.ended_at, t.started_at + interval '12 hours'), t.started_at + interval '12 hours') + interval '10 minutes') AND ((NOT c.is_test) OR is_admin())
    AND (NOT (EXISTS (SELECT 1 FROM founders_excluded e WHERE (e.user_id = c.user_id)))));   -- v178

CREATE OR REPLACE FUNCTION public.lb_stats_rows(p_period text DEFAULT 'all'::text, p_sort text DEFAULT 'quantity'::text, p_anchor date default null)
 RETURNS TABLE(pos integer, user_id uuid, catch_count integer, species_count integer, spot_count integer, biggest_kg numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with base as (
    select c.*,
           count(*) over (partition by c.trip_id, c.species) as grp_n,
           lag(c.created_at) over (partition by c.user_id order by c.created_at, c.id) as prev_at
      from public.lb_countable c
      cross join public.lb_period_bounds(p_period, p_anchor) bounds
     where c.date >= bounds.start_date
       and (bounds.end_date is null or c.date < bounds.end_date)
  ),
  ok as (
    select b.* from base b
      left join public.lb_review r on r.trip_id = b.trip_id and r.species = b.species
     where (b.grp_n <= 30 or r.status = 'approved')
       and (b.prev_at is null or b.created_at - b.prev_at >= interval '1 minute')
  ),
  agg as (
    select o.user_id,
           count(*)::int                  as catch_count,
           count(distinct o.species) filter (where exists (select 1 from public.lb_species_review sr
                                      where sr.user_id = o.user_id and sr.species = o.species and sr.status = 'approved'))::int as species_count,   -- v172：每人每個新魚種要審核一次
           count(distinct o.species)::int as species_raw,   -- v172：數量王者排序照用原本魚種數（唔受審核影響）
           count(distinct o.spot)::int    as spot_count,
           max(o.weight_kg) filter (where sl.max_kg is null or o.weight_kg <= sl.max_kg
                                    or exists (select 1 from public.lb_catch_approval a
                                                where a.catch_id = o.id and a.weight_kg = o.weight_kg)) as biggest_kg   -- v159：未批准嘅超重唔計
      from ok o
      left join public.species_limits sl on sl.species = o.species
     group by o.user_id
  )
  select (row_number() over (
            order by case when p_sort = 'species' then a.species_count else a.catch_count end desc,
                     case when p_sort = 'species' then a.biggest_kg else a.species_raw end desc nulls last,
                     a.user_id))::int,
         a.user_id, a.catch_count, a.species_count, a.spot_count, a.biggest_kg
    from agg a
   where p_sort <> 'species' or a.species_count > 0;   -- v172：品種榜唔顯示 0 個已批准魚種
$function$;

create or replace function public.lb_user_photo(p_user uuid)
returns text language sql stable security definer set search_path = public as $$
  select coalesce(
    (select c.photo_url from public.lb_rep_photo r join public.catches c on c.id = r.catch_id
      where r.user_id = p_user and c.user_id = p_user and not c.admin_excluded
        and (not c.is_test or public.is_admin())
        and position('/catch-photos/' || p_user::text || '/' in coalesce(c.photo_url, '')) > 0),
    (select c.photo_url from public.lb_countable lc join public.catches c on c.id = lc.id
      left join public.species_limits sl on sl.species = c.species
      where c.user_id = p_user and position('/catch-photos/' || p_user::text || '/' in coalesce(c.photo_url, '')) > 0
        and (c.weight_kg is null or sl.max_kg is null or c.weight_kg <= sl.max_kg
             or exists (select 1 from public.lb_catch_approval a where a.catch_id = c.id and a.weight_kg = c.weight_kg))
      order by c.weight_kg desc nulls last, c.created_at desc limit 1));
$$;

commit;
