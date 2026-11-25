-- 還原 v225 排行榜 migration，重建 v225 之前嘅函數同權限。
-- 還原後前端要同時 revert 到 v225 之前（舊前端唔識 p_anchor，新前端撞舊函數會讀唔到排行榜）。

begin;

drop function if exists public.lb_my_rank(text, text, date);
drop function if exists public.lb_stats(text, text, date);
drop function if exists public.lb_stats_rows(text, text, date);
drop function if exists public.lb_biggest(text, date);
drop function if exists public.lb_period_bounds(text, date);

-- lb_stats_rows
CREATE OR REPLACE FUNCTION public.lb_stats_rows(p_period text DEFAULT 'all'::text, p_sort text DEFAULT 'quantity'::text)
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
     where c.date >= public.lb_period_start(p_period)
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

-- lb_biggest
CREATE OR REPLACE FUNCTION public.lb_biggest(p_period text DEFAULT 'all'::text)
 RETURNS TABLE(pos integer, catch_id uuid, display_name text, is_mine boolean, species text, species_icon text, weight_kg numeric, catch_date date, catch_time time without time zone, pending boolean, photo_url text, like_count integer, liked boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with best as (
    select distinct on (w.user_id) c.*
      from public.lb_weight_cand() w
      join public.catches c on c.id = w.id
     where w.ok and w.date >= public.lb_period_start(p_period)
     order by w.user_id, c.weight_kg desc, c.date asc, c.created_at asc
  )
  select (row_number() over (order by b.weight_kg desc, b.date asc, b.created_at asc))::int,
         b.id, u.display_name, (b.user_id = auth.uid()),
         b.species, b.species_icon, b.weight_kg, b.date, b.time, false,
         case when position('/catch-photos/' || b.user_id::text || '/' in coalesce(b.photo_url, '')) > 0 then b.photo_url end,
         (select count(*)::int from public.lb_likes l where l.board = 'biggest' and l.target = b.id),
         exists (select 1 from public.lb_likes l where l.board = 'biggest' and l.target = b.id and l.user_id = auth.uid())
    from best b
    left join public.users u on u.id = b.user_id
   order by 1
   limit 10;
$function$;

-- lb_stats
CREATE OR REPLACE FUNCTION public.lb_stats(p_period text DEFAULT 'all'::text, p_sort text DEFAULT 'quantity'::text)
 RETURNS TABLE(pos integer, display_name text, is_mine boolean, catch_count integer, species_count integer, spot_count integer, biggest_kg numeric, entry_id uuid, photo_url text, like_count integer, liked boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select s.pos, u.display_name, (s.user_id = auth.uid()),
         s.catch_count, s.species_count, s.spot_count, s.biggest_kg,
         u.public_id, public.lb_user_photo(s.user_id),
         (select count(*)::int from public.lb_likes l
           where l.board = (case when p_sort = 'species' then 'species' else 'quantity' end) and l.target = u.public_id),
         exists (select 1 from public.lb_likes l
           where l.board = (case when p_sort = 'species' then 'species' else 'quantity' end) and l.target = u.public_id
             and l.user_id = auth.uid())
    from public.lb_stats_rows(p_period, p_sort) s
    left join public.users u on u.id = s.user_id
   order by s.pos
   limit 10;
$function$;

-- lb_my_rank
CREATE OR REPLACE FUNCTION public.lb_my_rank(p_board text DEFAULT 'biggest'::text, p_period text DEFAULT 'all'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  me uuid := auth.uid();
  v_rank int; v_val numeric; v_above numeric; v_total int; v_pending boolean; v_pending_sp int := 0;
begin
  if me is null then raise exception 'not signed in'; end if;
  if p_board = 'biggest' then
    with best as (
      select distinct on (w.user_id) w.user_id, w.weight_kg, w.date, w.created_at
        from public.lb_weight_cand() w
       where w.ok and w.date >= public.lb_period_start(p_period)
       order by w.user_id, w.weight_kg desc, w.date asc, w.created_at asc
    ), r as (
      select b.user_id, b.weight_kg as v,
             row_number() over (order by b.weight_kg desc, b.date asc, b.created_at asc)::int as pos
        from best b
    )
    select m.pos, m.v, (select r2.v from r r2 where r2.pos = m.pos - 1), (select count(*)::int from r)
      into v_rank, v_val, v_above, v_total
      from r m where m.user_id = me;
    if v_total is null then select count(distinct w.user_id)::int into v_total from public.lb_weight_cand() w
                             where w.ok and w.date >= public.lb_period_start(p_period); end if;
    select exists (select 1 from public.lb_weight_cand() w
                    where w.user_id = me and not w.ok and w.date >= public.lb_period_start(p_period)) into v_pending;
  elsif p_board in ('quantity', 'species') then
    with r as (
      select s.user_id, s.pos,
             (case when p_board = 'species' then s.species_count else s.catch_count end)::numeric as v
        from public.lb_stats_rows(p_period, p_board) s
    )
    select m.pos, m.v, (select r2.v from r r2 where r2.pos = m.pos - 1), (select count(*)::int from r)
      into v_rank, v_val, v_above, v_total
      from r m where m.user_id = me;
    if v_total is null then select count(*)::int into v_total from public.lb_stats_rows(p_period, p_board); end if;
    select exists (select 1 from public.lb_review_queue q
                    where q.user_id = me
                      and exists (select 1 from public.lb_countable c
                                   where c.trip_id = q.trip_id and c.species = q.species
                                     and c.date >= public.lb_period_start(p_period))) into v_pending;
    if p_board = 'species' then   -- v172：新魚種待審核（只計自己）
      select count(*)::int into v_pending_sp from public.lb_species_pending() p where p.user_id = me;
      v_pending := coalesce(v_pending, false) or v_pending_sp > 0;
    end if;
  else
    raise exception 'bad board';
  end if;
  return jsonb_build_object('board', p_board, 'period', p_period, 'rank', v_rank, 'value', v_val,
                            'gap', case when v_rank > 1 then v_above - v_val end,
                            'total', v_total, 'pending', coalesce(v_pending, false), 'pending_species', v_pending_sp);
end $function$;

revoke all on function public.lb_stats_rows(text, text) from public, anon, authenticated;
revoke all on function public.lb_biggest(text) from public, anon;
revoke all on function public.lb_stats(text, text) from public, anon;
revoke all on function public.lb_my_rank(text, text) from public, anon;
grant execute on function public.lb_biggest(text) to authenticated;
grant execute on function public.lb_stats(text, text) to authenticated;
grant execute on function public.lb_my_rank(text, text) to authenticated;

notify pgrst, 'reload schema';
commit;
