-- 只喺測試庫 qyijyrcbzalvqiautvjf 跑。全部 fixture 會 rollback。
-- 驗證：只回傳呼叫者自己已對上批准嘅魚獲 ID；其他人、pending、rejected、對唔上嘅批准都唔會出現。

begin;

insert into auth.users (id, email)
values ('23200000-0000-4000-8000-000000000001', 'v232-rpc-a@example.invalid'),
       ('23200000-0000-4000-8000-000000000002', 'v232-rpc-b@example.invalid');
insert into public.users (id, email, display_name)
values ('23200000-0000-4000-8000-000000000001', 'v232-rpc-a@example.invalid', 'v232 rpc A'),
       ('23200000-0000-4000-8000-000000000002', 'v232-rpc-b@example.invalid', 'v232 rpc B')
on conflict (id) do update set display_name = excluded.display_name;

insert into public.fishing_trips (id, user_id, started_at, ended_at, spot) values
  ('23200000-0000-4000-8001-000000000001', '23200000-0000-4000-8000-000000000001',
   now() - interval '2 hours', now() - interval '10 minutes', 'fixture'),
  ('23200000-0000-4000-8001-000000000002', '23200000-0000-4000-8000-000000000002',
   now() - interval '2 hours', now() - interval '10 minutes', 'fixture');

insert into public.catches
  (id, user_id, trip_id, created_at, species, weight, weight_kg, proof_path, spot, date, method, bait,
   photo_url, photo_hash, photo_age_sec, latitude, longitude)
select v.id::uuid, v.uid::uuid, v.tid::uuid, now() - interval '40 minutes',
       '泥鯭', 1.65, 1, v.uid || '/v232-proof.jpg',
       'secret-spot-should-not-leak', (now() at time zone 'Asia/Hong_Kong')::date, '路亞', '麵包',
       'https://example.invalid/catch-photos/' || v.uid || '/' || v.id || '.jpg',
       md5(v.id), 0, 22.28, 114.15
from (values
  ('23200000-0000-4000-8002-000000000001', '23200000-0000-4000-8000-000000000001', '23200000-0000-4000-8001-000000000001'), -- A approved
  ('23200000-0000-4000-8002-000000000002', '23200000-0000-4000-8000-000000000001', '23200000-0000-4000-8001-000000000001'), -- A pending
  ('23200000-0000-4000-8002-000000000003', '23200000-0000-4000-8000-000000000001', '23200000-0000-4000-8001-000000000001'), -- A rejected
  ('23200000-0000-4000-8002-000000000004', '23200000-0000-4000-8000-000000000001', '23200000-0000-4000-8001-000000000001'), -- A mismatched approval
  ('23200000-0000-4000-8002-000000000005', '23200000-0000-4000-8000-000000000002', '23200000-0000-4000-8001-000000000002')  -- B approved
) as v(id, uid, tid);

insert into public.lb_catch_approval (catch_id, species, weight_kg, proof_path, photo_url, approved_by)
select id, species, weight_kg, proof_path, photo_url, '23200000-0000-4000-8000-000000000001'
from public.catches where id in (
  '23200000-0000-4000-8002-000000000001',
  '23200000-0000-4000-8002-000000000005'
);
-- 重量對唔上，唔應該算已上榜
insert into public.lb_catch_approval (catch_id, species, weight_kg, proof_path, photo_url, approved_by)
select id, species, 9.99, proof_path, photo_url, '23200000-0000-4000-8000-000000000001'
from public.catches where id = '23200000-0000-4000-8002-000000000004';
update public.catches set admin_excluded = true where id = '23200000-0000-4000-8002-000000000003';

do $$
begin
  if not exists (
    select 1 from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'lb_my_approved_catch_ids'
      and pg_get_function_result(p.oid) = 'uuid[]'
  ) then
    raise exception 'RPC must return uuid[] only';
  end if;
  if has_function_privilege('anon', 'public.lb_my_approved_catch_ids()', 'execute') then
    raise exception 'anon must not execute lb_my_approved_catch_ids';
  end if;
  if not has_function_privilege('authenticated', 'public.lb_my_approved_catch_ids()', 'execute') then
    raise exception 'authenticated must be able to execute lb_my_approved_catch_ids';
  end if;
end;
$$;

-- 未登入（auth.uid() null）應回傳空陣列，唔好泄漏
select set_config('request.jwt.claims', '', true);
do $$
begin
  if public.lb_my_approved_catch_ids() is distinct from '{}'::uuid[] then
    raise exception 'Logged-out call must return an empty array';
  end if;
end;
$$;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"23200000-0000-4000-8000-000000000001","role":"authenticated"}', true);
do $$
declare ids uuid[];
begin
  ids := public.lb_my_approved_catch_ids();
  if ids is distinct from array['23200000-0000-4000-8002-000000000001'::uuid] then
    raise exception 'User A must see only their own matching approved catch, got %', ids;
  end if;
end;
$$;

select set_config('request.jwt.claims', '{"sub":"23200000-0000-4000-8000-000000000002","role":"authenticated"}', true);
do $$
declare ids uuid[];
begin
  ids := public.lb_my_approved_catch_ids();
  if ids is distinct from array['23200000-0000-4000-8002-000000000005'::uuid] then
    raise exception 'User B must see only their own approved catch, got %', ids;
  end if;
end;
$$;

rollback;
