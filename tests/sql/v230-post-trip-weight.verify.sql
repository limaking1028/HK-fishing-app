-- Run as the SQL Editor owner on test project qyijyrcbzalvqiautvjf.
-- All fixtures and approvals are rolled back. Each assertion raises on failure.

begin;

insert into auth.users (id, email)
values ('21800000-0000-4000-8000-000000000001', 'v230-fish-a@example.invalid'),
       ('21800000-0000-4000-8000-000000000002', 'v230-fish-b@example.invalid'),
       ('21800000-0000-4000-8000-000000000003', 'v230-admin@example.invalid');
insert into public.users (id, email, display_name)
values ('21800000-0000-4000-8000-000000000001', 'v230-fish-a@example.invalid', 'v230 fixture A'),
       ('21800000-0000-4000-8000-000000000002', 'v230-fish-b@example.invalid', 'v230 fixture B'),
       ('21800000-0000-4000-8000-000000000003', 'v230-admin@example.invalid', 'v230 fixture admin')
on conflict (id) do update set display_name = excluded.display_name;
insert into public.admins (user_id) values ('21800000-0000-4000-8000-000000000003');

insert into public.fishing_trips (id, user_id, started_at, ended_at, spot) values
  ('21800000-0000-4000-8001-000000000001', '21800000-0000-4000-8000-000000000001', now() - interval '2 hours', now() - interval '3 minutes', 'fixture'),
  ('21800000-0000-4000-8001-000000000002', '21800000-0000-4000-8000-000000000002', now() - interval '2 hours', now() - interval '3 minutes', 'fixture'),
  ('21800000-0000-4000-8001-000000000003', '21800000-0000-4000-8000-000000000001', now() - interval '13 hours', null, 'fixture');

-- Use a weight under the species limit for the tie-break and a separate approved big catch.
-- All photo URLs are synthetic qualifying paths. Nothing is fetched from Storage.
insert into public.catches
  (id, user_id, trip_id, created_at, species, weight, weight_kg, proof_path, spot, date, method, bait,
   photo_url, photo_hash, photo_age_sec, latitude, longitude)
select v.id::uuid, v.uid::uuid, v.tid::uuid, now() - v.age, v.species,
       v.jin, v.kg, case when v.proof then v.uid || '/v230-proof.jpg' end,
       'fixture', (now() at time zone 'Asia/Hong_Kong')::date, '路亞', '麵包',
       'https://example.invalid/catch-photos/' || v.uid || '/' || v.id || '.jpg',
       md5(v.id), 0, 22.28, 114.15
from (values
  ('21800000-0000-4000-8002-000000000001', '21800000-0000-4000-8000-000000000001', '21800000-0000-4000-8001-000000000001', interval '1 hour', '泥鯭', null::numeric, null::numeric, false),
  ('21800000-0000-4000-8002-000000000002', '21800000-0000-4000-8000-000000000002', '21800000-0000-4000-8001-000000000002', interval '1 hour', '泥鯭', 1.65, 1, false),
  ('21800000-0000-4000-8002-000000000003', '21800000-0000-4000-8000-000000000003', null, interval '1 hour', '牛廣GT', 99.20, 59.999, true),
  ('21800000-0000-4000-8002-000000000004', '21800000-0000-4000-8000-000000000001', '21800000-0000-4000-8001-000000000003', interval '45 minutes', '釘公', null, null, true),
  ('21800000-0000-4000-8002-000000000005', '21800000-0000-4000-8000-000000000001', '21800000-0000-4000-8001-000000000003', interval '2 hours', '釘公', null, null, false)
) as v(id, uid, tid, age, species, jin, kg, proof);

insert into public.lb_species_review (user_id, species, status) values
  ('21800000-0000-4000-8000-000000000001', '泥鯭', 'approved'),
  ('21800000-0000-4000-8000-000000000002', '泥鯭', 'approved');

do $$
declare
  unweighed constant uuid := '21800000-0000-4000-8002-000000000001';
  no_proof constant uuid := '21800000-0000-4000-8002-000000000002';
  with_proof constant uuid := '21800000-0000-4000-8002-000000000003';
  overdue_trip constant uuid := '21800000-0000-4000-8001-000000000003';
  uid_a constant uuid := '21800000-0000-4000-8000-000000000001';
  uid_b constant uuid := '21800000-0000-4000-8000-000000000002';
  rank_a int;
  rank_b int;
begin
  if not exists (select 1 from public.catches where id = unweighed and leaderboard_eligible) then
    raise exception 'Unweighed catch must be eligible';
  end if;
  if not exists (select 1 from public.lb_countable where id = unweighed and weight_kg is null) then
    raise exception 'Unweighed catch must count';
  end if;
  if exists (select 1 from public.lb_weight_cand() where id in
    (unweighed, no_proof, '21800000-0000-4000-8002-000000000004')) then
    raise exception 'Weight candidates must have positive weight and proof';
  end if;
  -- Check the underlying queue as the SQL Editor owner, including on installs
  -- where the optional authenticated admin wrapper is absent.
  if not exists (select 1 from public.lb_pending_ids() id where id = with_proof)
     or exists (select 1 from public.lb_pending_ids() id
                where id = '21800000-0000-4000-8002-000000000004') then
    raise exception 'Pending queue must include only catches with weight and proof';
  end if;
  if public.lb_user_photo(uid_a) is null then
    raise exception 'Countable unweighed catches can represent a user';
  end if;
  if exists (select 1 from public.lb_countable where id = '21800000-0000-4000-8002-000000000004')
     or not exists (select 1 from public.lb_countable where id = '21800000-0000-4000-8002-000000000005') then
    raise exception 'Open trip count stops at start + 12h10m';
  end if;
  if public.catch_supplement_deadline(overdue_trip, uid_a, now() - interval '2 hours')
     is distinct from now() + interval '4 hours' then
    raise exception 'Open trip supplement deadline must be start + 17h';
  end if;
  if public.catch_supplement_deadline(overdue_trip, uid_b, now() - interval '2 hours')
     is distinct from now() + interval '3 hours' then
    raise exception 'Another user’s trip must not extend a catch deadline';
  end if;
  select pos into rank_a from public.lb_stats_rows('all', 'species', null) where user_id = uid_a;
  select pos into rank_b from public.lb_stats_rows('all', 'species', null) where user_id = uid_b;
  if rank_b is null or rank_a is null or rank_b >= rank_a then
    raise exception 'Species tie-break must put null biggest_kg last';
  end if;
end;
$$;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"21800000-0000-4000-8000-000000000003","role":"authenticated"}', true);
do $$
begin
  if not public.is_admin() then raise exception 'Admin fixture was not recognized'; end if;
  if to_regprocedure('public.admin_lb_pending()') is not null then
    if not exists (select 1 from jsonb_array_elements(public.admin_lb_pending()) c
        where c->>'id' = '21800000-0000-4000-8002-000000000003')
       or exists (select 1 from jsonb_array_elements(public.admin_lb_pending()) c
        where c->>'id' = '21800000-0000-4000-8002-000000000004') then
      raise exception 'Admin queue must include only catches with weight and proof';
    end if;
  end if;
end;
$$;
reset role;

insert into public.lb_catch_approval (catch_id, species, weight_kg, proof_path, photo_url, approved_by)
select id, species, weight_kg, proof_path, photo_url, '21800000-0000-4000-8000-000000000003'
from public.catches where id = '21800000-0000-4000-8002-000000000003';
set local role authenticated;
do $$
begin
  if not exists (select 1 from public.lb_biggest('month', null) where catch_id = '21800000-0000-4000-8002-000000000003') then
    raise exception 'Matching admin approval must qualify for the weight board';
  end if;
end;
$$;
rollback;

begin;

insert into auth.users (id, email) values
  ('21800000-0000-4000-8000-000000000001', 'v230-fish-a@example.invalid'),
  ('21800000-0000-4000-8000-000000000003', 'v230-admin@example.invalid');
insert into public.users (id, email, display_name) values
  ('21800000-0000-4000-8000-000000000001', 'v230-fish-a@example.invalid', 'v230 fixture A'),
  ('21800000-0000-4000-8000-000000000003', 'v230-admin@example.invalid', 'v230 fixture admin')
on conflict (id) do update set display_name = excluded.display_name;
insert into public.admins (user_id) values ('21800000-0000-4000-8000-000000000003');

insert into public.fishing_trips (id, user_id, started_at, ended_at) values
  ('21800000-0000-4000-8001-000000000001', '21800000-0000-4000-8000-000000000001', now() - interval '6 hours', now() - interval '4 hours 59 minutes'),
  ('21800000-0000-4000-8001-000000000002', '21800000-0000-4000-8000-000000000001', now() - interval '6 hours', now() - interval '5 hours 1 minute'),
  ('21800000-0000-4000-8001-000000000003', '21800000-0000-4000-8000-000000000003', now() - interval '6 hours', now() - interval '5 hours 1 minute');

insert into public.catches (id, user_id, trip_id, created_at, species, spot, date, method, bait,
                            photo_url, photo_hash, photo_age_sec, latitude, longitude)
select v.id::uuid, v.uid::uuid, v.tid::uuid, now() - v.age, '泥鯭', 'fixture',
       ((now() - v.age) at time zone 'Asia/Hong_Kong')::date, '路亞', '麵包',
       'https://example.invalid/catch-photos/' || v.uid || '/' || v.id || '.jpg', md5(v.id), 60, 22.28, 114.15
from (values
  ('21800000-0000-4000-8002-000000000001', '21800000-0000-4000-8000-000000000001', '21800000-0000-4000-8001-000000000001', interval '5 hours 20 minutes'),
  ('21800000-0000-4000-8002-000000000002', '21800000-0000-4000-8000-000000000001', '21800000-0000-4000-8001-000000000002', interval '5 hours 20 minutes'),
  ('21800000-0000-4000-8002-000000000003', '21800000-0000-4000-8000-000000000003', '21800000-0000-4000-8001-000000000003', interval '5 hours 20 minutes'),
  ('21800000-0000-4000-8002-000000000004', '21800000-0000-4000-8000-000000000001', null, interval '31 minutes'),
  ('21800000-0000-4000-8002-000000000005', '21800000-0000-4000-8000-000000000001', null, interval '5 hours 1 minute')
) as v(id, uid, tid, age);
-- Force the next weight edit to prove the trigger reevaluates eligibility.
alter table public.catches disable trigger catches_eligibility;
update public.catches set leaderboard_eligible = false where id = '21800000-0000-4000-8002-000000000001';
alter table public.catches enable trigger catches_eligibility;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"21800000-0000-4000-8000-000000000001","role":"authenticated"}', true);

do $$
declare
  open_catch constant uuid := '21800000-0000-4000-8002-000000000001';
  closed_catch constant uuid := '21800000-0000-4000-8002-000000000002';
  solo_catch constant uuid := '21800000-0000-4000-8002-000000000004';
  solo_closed constant uuid := '21800000-0000-4000-8002-000000000005';
  photo_before text;
  trip_before public.fishing_trips;
  trip_after public.fishing_trips;
begin
  update public.catches set weight = 1.65, weight_kg = 1, weight_input = 1, weight_unit = 'kg' where id = open_catch;
  if not exists (select 1 from public.catches where id = open_catch and weight_kg = 1 and leaderboard_eligible) then
    raise exception '4h59m edit should succeed and reevaluate eligibility';
  end if;
  update public.catches set length = 20 where id = solo_catch;
  if not exists (select 1 from public.catches where id = solo_catch and length = 20) then
    raise exception 'Catch without a trip should be editable within five hours';
  end if;
  begin
    update public.catches set length = 20 where id = closed_catch;
    raise exception 'Trip deadline was bypassed';
  exception when raise_exception then
    if sqlerrm <> 'supplement_window_closed' then raise; end if;
  end;
  begin
    update public.catches set length = 20 where id = solo_closed;
    raise exception 'Standalone catch deadline was bypassed';
  exception when raise_exception then
    if sqlerrm <> 'supplement_window_closed' then raise; end if;
  end;
  select photo_url into strict photo_before from public.catches where id = solo_catch;
  update public.catches set photo_url = 'https://example.invalid/late.jpg', photo_hash = 'late', photo_age_sec = 0 where id = solo_catch;
  if not exists (select 1 from public.catches where id = solo_catch and photo_url = photo_before
                 and photo_hash = md5(solo_catch::text) and photo_age_sec = 60) then
    raise exception 'Late photo edit should keep the original photo fields';
  end if;
  insert into public.catches (id, user_id, trip_id, species, spot, date, method, bait)
  select id, user_id, trip_id, species, spot, date, method, bait from public.catches where id = closed_catch
  on conflict (id) do update set weight = excluded.weight;
  if not found then raise exception 'Same-value upsert must succeed after lock'; end if;

  select * into strict trip_before from public.fishing_trips where id = '21800000-0000-4000-8001-000000000002';
  update public.fishing_trips set started_at = now(), ended_at = null, spot = 'fixture edited' where id = trip_before.id
  returning * into strict trip_after;
  if trip_after.started_at <> trip_before.started_at or trip_after.ended_at is distinct from trip_before.ended_at
     or trip_after.spot <> 'fixture edited' then raise exception 'Ended trip timestamps are immutable'; end if;
  begin
    insert into public.fishing_trips (user_id, started_at) values (auth.uid(), now() - interval '7 hours');
    raise exception '7h-old trip start was accepted';
  exception when raise_exception then
    if sqlerrm <> 'invalid_trip_start' then raise; end if;
  end;
end;
$$;

select set_config('request.jwt.claims', '{"sub":"21800000-0000-4000-8000-000000000003","role":"authenticated"}', true);
do $$
begin
  update public.catches set length = 20 where id = '21800000-0000-4000-8002-000000000003';
  if not exists (select 1 from public.catches where id = '21800000-0000-4000-8002-000000000003' and length = 20) then
    raise exception 'Admin should be able to make a 5h01m edit';
  end if;
end;
$$;
rollback;
