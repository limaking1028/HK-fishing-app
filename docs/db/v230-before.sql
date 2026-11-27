-- Repo 基準（v160、v178、v190、v225）。尚未由測試庫匯出或確認 drift。
-- 下列為唯讀匯出查詢，只喺測試庫 qyijyrcbzalvqiautvjf 跑。
-- select pg_get_functiondef(signature::regprocedure) || ';'
-- from (values ('public.catches_set_eligibility()'), ('public.catches_lock_created_at()'),
--   ('public.lb_weight_cand()'), ('public.lb_stats_rows(text,text,date)'), ('public.lb_my_rank(text,text,date)'),
--   ('public.lb_biggest(text,date)'), ('public.lb_user_photo(uuid)'), ('public.lb_pending_ids()'),
--   ('public.admin_lb_pending()')) as f(signature);
-- select 'create or replace view public.lb_countable as ' || pg_get_viewdef('public.lb_countable'::regclass, true);
-- select pg_get_triggerdef(oid) || ';' from pg_trigger
-- where tgrelid in ('public.catches'::regclass, 'public.fishing_trips'::regclass) and not tgisinternal order by tgrelid, tgname;
--
-- lb_my_rank 嘅數量／品種分支使用 lb_stats_rows，唔需要另外改排序。
-- 下面係比對用快照。還原只使用 rollback-v230-post-trip-weight.sql。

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
    elsif new.weight_kg is null then
      reason := 'weight_too_high';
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
  WHERE (c.leaderboard_eligible AND (c.user_id IS NOT NULL) AND (NOT is_banned(c.user_id)) AND (c.created_at >= t.started_at) AND ((t.ended_at IS NULL) OR (c.created_at <= (t.ended_at + '00:10:00'::interval))) AND ((NOT c.is_test) OR is_admin())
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
                     case when p_sort = 'species' then a.biggest_kg else a.species_raw end desc,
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
        and (sl.max_kg is null or c.weight_kg <= sl.max_kg
             or exists (select 1 from public.lb_catch_approval a where a.catch_id = c.id and a.weight_kg = c.weight_kg))
      order by c.weight_kg desc nulls last, c.created_at desc limit 1));
$$;

CREATE OR REPLACE FUNCTION public.lb_my_rank(p_board text DEFAULT 'biggest'::text, p_period text DEFAULT 'all'::text, p_anchor date default null)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  me uuid := auth.uid();
  v_rank int; v_val numeric; v_third numeric; v_total int; v_pending boolean; v_pending_sp int := 0;
  bounds record;
begin
  if me is null then raise exception 'not signed in'; end if;
  select * into bounds from public.lb_period_bounds(p_period, p_anchor);
  if p_board = 'biggest' then
    with best as (
      select distinct on (w.user_id) w.user_id, w.weight_kg, w.date, w.created_at
        from public.lb_weight_cand() w
       where w.ok and w.date >= bounds.start_date
         and (bounds.end_date is null or w.date < bounds.end_date)
       order by w.user_id, w.weight_kg desc, w.date asc, w.created_at asc
    ), r as (
      select b.user_id, b.weight_kg as v,
             row_number() over (order by b.weight_kg desc, b.date asc, b.created_at asc)::int as pos
        from best b
    )
    select m.pos, m.v, (select r2.v from r r2 where r2.pos = 3), (select count(*)::int from r)
      into v_rank, v_val, v_third, v_total
      from r m where m.user_id = me;
    if v_total is null then
      select count(distinct w.user_id)::int into v_total from public.lb_weight_cand() w
       where w.ok and w.date >= bounds.start_date
         and (bounds.end_date is null or w.date < bounds.end_date);
    end if;
    select exists (
      select 1 from public.lb_weight_cand() w
       where w.user_id = me and not w.ok and w.date >= bounds.start_date
         and (bounds.end_date is null or w.date < bounds.end_date)
    ) into v_pending;
  elsif p_board in ('quantity', 'species') then
    with r as (
      select s.user_id, s.pos,
             (case when p_board = 'species' then s.species_count else s.catch_count end)::numeric as v
        from public.lb_stats_rows(p_period, p_board, p_anchor) s
    )
    select m.pos, m.v, (select r2.v from r r2 where r2.pos = 3), (select count(*)::int from r)
      into v_rank, v_val, v_third, v_total
      from r m where m.user_id = me;
    if v_total is null then select count(*)::int into v_total from public.lb_stats_rows(p_period, p_board, p_anchor); end if;
    select exists (select 1 from public.lb_review_queue q
                    where q.user_id = me
                      and exists (select 1 from public.lb_countable c
                                   where c.trip_id = q.trip_id and c.species = q.species
                                     and c.date >= bounds.start_date
                                     and (bounds.end_date is null or c.date < bounds.end_date))) into v_pending;
    if p_board = 'species' then   -- v172：新魚種待審核（只計自己）
      select count(*)::int into v_pending_sp from public.lb_species_pending() p where p.user_id = me;
      v_pending := coalesce(v_pending, false) or v_pending_sp > 0;
    end if;
  else
    raise exception 'bad board';
  end if;
  return jsonb_build_object('board', p_board, 'period', p_period, 'rank', v_rank, 'value', v_val,
                            'gap', case when v_rank > 3 then v_third - v_val end,
                            'total', v_total, 'pending', coalesce(v_pending, false), 'pending_species', v_pending_sp);
end $function$;

-- v190
create or replace function public.catches_lock_created_at()
 returns trigger language plpgsql security definer set search_path to 'public' as $$
begin
  if auth.uid() is not null and not public.is_admin() then
    if TG_OP = 'INSERT' then new.created_at := now();
    else new.created_at := old.created_at; end if;
  end if;
  return new;
end $$;
-- v190 / v109
create trigger catches_a_lock_created_at before insert or update on public.catches
  for each row execute function public.catches_lock_created_at();
create trigger catches_eligibility before insert or update on public.catches
  for each row execute function public.catches_set_eligibility();
