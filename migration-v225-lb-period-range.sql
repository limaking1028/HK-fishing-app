-- v225：香港時間排行榜，支援指定月份／年度。總榜同舊 quarter 呼叫照舊。
begin;

create or replace function public.lb_period_bounds(p_period text, p_anchor date default null)
returns table (start_date date, end_date date)
language sql stable set search_path = public as $$
  with input as (
    select coalesce(p_anchor, (now() at time zone 'Asia/Hong_Kong')::date)::timestamp as anchor
  ), bounds as (
    select case when p_period in ('month', 'quarter', 'year')
                then date_trunc(p_period, anchor)::date
                else date '1900-01-01' end as start_date,
           case p_period when 'month' then interval '1 month'
                         when 'quarter' then interval '3 months'
                         when 'year' then interval '1 year' end as duration
      from input
  )
  select start_date, (start_date + duration)::date from bounds;
$$;
revoke all on function public.lb_period_bounds(text, date) from public, anon;

drop function if exists public.lb_my_rank(text, text);
drop function if exists public.lb_stats(text, text);
drop function if exists public.lb_stats_rows(text, text);
drop function if exists public.lb_biggest(text);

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

create function public.lb_biggest(p_period text default 'all', p_anchor date default null)
returns table (
  pos int, catch_id uuid, display_name text, is_mine boolean,
  species text, species_icon text, weight_kg numeric, catch_date date, catch_time time, pending boolean,
  photo_url text, like_count int, liked boolean
)
language sql stable security definer set search_path = public as $$
  with best as (
    select distinct on (w.user_id) c.*
      from public.lb_weight_cand() w
      join public.catches c on c.id = w.id
      cross join public.lb_period_bounds(p_period, p_anchor) bounds
     where w.ok and w.date >= bounds.start_date
       and (bounds.end_date is null or w.date < bounds.end_date)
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
$$;

create function public.lb_stats(p_period text default 'all', p_sort text default 'quantity', p_anchor date default null)
returns table (pos int, display_name text, is_mine boolean,
               catch_count int, species_count int, spot_count int, biggest_kg numeric,
               entry_id uuid, photo_url text, like_count int, liked boolean)
language sql stable security definer set search_path = public as $$
  select s.pos, u.display_name, (s.user_id = auth.uid()),
         s.catch_count, s.species_count, s.spot_count, s.biggest_kg,
         u.public_id, public.lb_user_photo(s.user_id),
         (select count(*)::int from public.lb_likes l
           where l.board = (case when p_sort = 'species' then 'species' else 'quantity' end) and l.target = u.public_id),
         exists (select 1 from public.lb_likes l
           where l.board = (case when p_sort = 'species' then 'species' else 'quantity' end) and l.target = u.public_id
             and l.user_id = auth.uid())
    from public.lb_stats_rows(p_period, p_sort, p_anchor) s
    left join public.users u on u.id = s.user_id
   order by s.pos
   limit 10;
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

-- lb_stats_rows 仍只供內部使用，因為直接回傳原始 user_id。
revoke all on function public.lb_stats_rows(text, text, date) from public, anon, authenticated;
revoke all on function public.lb_biggest(text, date) from public, anon;
revoke all on function public.lb_stats(text, text, date) from public, anon;
revoke all on function public.lb_my_rank(text, text, date) from public, anon;
grant execute on function public.lb_biggest(text, date) to authenticated;
grant execute on function public.lb_stats(text, text, date) to authenticated;
grant execute on function public.lb_my_rank(text, text, date) to authenticated;

notify pgrst, 'reload schema';
commit;
