-- 只喺測試庫 qyijyrcbzalvqiautvjf 跑。全部 fixture 會 rollback。
-- 驗證：主人改 pending／approved／rejected 嘅重量／長度／磅相被擋；
-- 合資格但無磅相仍可改；管理員批准／拒絕同改欄仍然得；主人可刪自己嘅魚獲。

begin;

insert into auth.users (id, email)
values ('23100000-0000-4000-8000-000000000001', 'v231-lock-a@example.invalid'),
       ('23100000-0000-4000-8000-000000000003', 'v231-lock-admin@example.invalid');
insert into public.users (id, email, display_name)
values ('23100000-0000-4000-8000-000000000001', 'v231-lock-a@example.invalid', 'v231 lock A'),
       ('23100000-0000-4000-8000-000000000003', 'v231-lock-admin@example.invalid', 'v231 lock admin')
on conflict (id) do update set display_name = excluded.display_name;
insert into public.admins (user_id) values ('23100000-0000-4000-8000-000000000003');

insert into public.fishing_trips (id, user_id, started_at, ended_at, spot) values
  ('23100000-0000-4000-8001-000000000001', '23100000-0000-4000-8000-000000000001',
   now() - interval '2 hours', now() - interval '10 minutes', 'fixture');

insert into public.catches
  (id, user_id, trip_id, created_at, species, weight, weight_kg, proof_path, spot, date, method, bait,
   photo_url, photo_hash, photo_age_sec, latitude, longitude)
select v.id::uuid, v.uid::uuid, '23100000-0000-4000-8001-000000000001', now() - interval '40 minutes',
       '泥鯭', v.jin, v.kg, case when v.proof then v.uid || '/v231-proof.jpg' end,
       'fixture', (now() at time zone 'Asia/Hong_Kong')::date, '路亞', '麵包',
       'https://example.invalid/catch-photos/' || v.uid || '/' || v.id || '.jpg',
       md5(v.id), 0, 22.28, 114.15
from (values
  ('23100000-0000-4000-8002-000000000001', '23100000-0000-4000-8000-000000000001', 1.65, 1::numeric, true),  -- pending
  ('23100000-0000-4000-8002-000000000002', '23100000-0000-4000-8000-000000000001', 1.65, 1, true),           -- approved
  ('23100000-0000-4000-8002-000000000003', '23100000-0000-4000-8000-000000000001', 1.65, 1, true),           -- rejected
  ('23100000-0000-4000-8002-000000000004', '23100000-0000-4000-8000-000000000001', 1.65, 1, false),          -- eligible, no proof
  ('23100000-0000-4000-8002-000000000005', '23100000-0000-4000-8000-000000000001', 1.65, 1, true),           -- delete me
  ('23100000-0000-4000-8002-000000000006', '23100000-0000-4000-8000-000000000001', 1.65, 1, true),           -- admin edit
  ('23100000-0000-4000-8002-000000000007', '23100000-0000-4000-8000-000000000001', 1.65, 1, true),           -- admin approve
  ('23100000-0000-4000-8002-000000000008', '23100000-0000-4000-8000-000000000001', 1.65, 1, true)            -- admin reject
) as v(id, uid, jin, kg, proof);

-- 批准同拒絕用 SQL Editor（auth.uid() null）預備，唔經已缺失嘅 admin_* RPC。
insert into public.lb_catch_approval (catch_id, species, weight_kg, proof_path, photo_url, approved_by)
select id, species, weight_kg, proof_path, photo_url, '23100000-0000-4000-8000-000000000003'
from public.catches where id = '23100000-0000-4000-8002-000000000002';
update public.catches set admin_excluded = true where id = '23100000-0000-4000-8002-000000000003';

do $$
begin
  if not exists (select 1 from public.catches where id = '23100000-0000-4000-8002-000000000001' and leaderboard_eligible and proof_path is not null) then
    raise exception 'Pending fixture must be eligible with proof';
  end if;
  if not exists (select 1 from public.catches where id = '23100000-0000-4000-8002-000000000004' and leaderboard_eligible and proof_path is null) then
    raise exception 'Eligible-without-proof fixture is not eligible';
  end if;
  if not exists (select 1 from public.catches where id = '23100000-0000-4000-8002-000000000003' and admin_excluded) then
    raise exception 'Rejected fixture missing admin_excluded';
  end if;
end;
$$;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"23100000-0000-4000-8000-000000000001","role":"authenticated"}', true);

do $$
declare
  pending constant uuid := '23100000-0000-4000-8002-000000000001';
  approved constant uuid := '23100000-0000-4000-8002-000000000002';
  rejected constant uuid := '23100000-0000-4000-8002-000000000003';
  no_proof constant uuid := '23100000-0000-4000-8002-000000000004';
  to_delete constant uuid := '23100000-0000-4000-8002-000000000005';
begin
  if public.is_admin() then raise exception 'Owner fixture must not be admin'; end if;

  begin
    update public.catches set weight = 2, weight_kg = 1.21 where id = pending;
    raise exception 'Owner was able to edit a pending catch';
  exception when raise_exception then
    if sqlerrm <> 'catch_review_locked' then raise; end if;
  end;
  begin
    update public.catches set length = 30 where id = approved;
    raise exception 'Owner was able to edit an approved catch';
  exception when raise_exception then
    if sqlerrm <> 'catch_review_locked' then raise; end if;
  end;
  begin
    update public.catches set proof_path = 'tampered.jpg' where id = rejected;
    raise exception 'Owner was able to edit a rejected catch';
  exception when raise_exception then
    if sqlerrm <> 'catch_review_locked' then raise; end if;
  end;

  -- 同值更新仍然得（舊客戶端重送相同資料）
  update public.catches set weight = weight, weight_kg = weight_kg where id = pending;
  if not found then raise exception 'Same-value update on pending must succeed'; end if;

  -- 舊客戶端改釣點唔應該被呢把鎖擋住
  update public.catches set spot = 'fixture owner spot' where id = pending;
  if not exists (select 1 from public.catches where id = pending and spot = 'fixture owner spot') then
    raise exception 'Owner should still be able to update non-supplement fields';
  end if;

  update public.catches set weight = 2.5, weight_kg = 1.51, proof_path = '23100000-0000-4000-8000-000000000001/v231-added-proof.jpg'
   where id = no_proof;
  if not exists (select 1 from public.catches where id = no_proof and weight_kg = 1.51 and proof_path is not null) then
    raise exception 'Eligible catch without proof should remain editable';
  end if;

  delete from public.catches where id = to_delete;
  if exists (select 1 from public.catches where id = to_delete) then
    raise exception 'Owner should still be able to delete their own catch';
  end if;
end;
$$;

-- 管理員路徑：模擬 SECURITY DEFINER RPC（測試庫未有 admin_lb_approve／admin_set_excluded）。
-- postgres 繞過 RLS（同 definer），jwt 保持管理員，觸發器見到 is_admin()。
reset role;
select set_config('request.jwt.claims', '{"sub":"23100000-0000-4000-8000-000000000003","role":"authenticated"}', true);
do $$
declare
  admin_edit constant uuid := '23100000-0000-4000-8002-000000000006';
  to_approve constant uuid := '23100000-0000-4000-8002-000000000007';
  to_reject constant uuid := '23100000-0000-4000-8002-000000000008';
begin
  if not public.is_admin() then raise exception 'Admin fixture was not recognized'; end if;
  update public.catches set length = 42 where id = admin_edit;
  if not exists (select 1 from public.catches where id = admin_edit and length = 42) then
    raise exception 'Admin should be able to edit a pending catch';
  end if;
  insert into public.lb_catch_approval (catch_id, species, weight_kg, proof_path, photo_url, approved_by)
  select id, species, weight_kg, proof_path, photo_url, auth.uid()
  from public.catches where id = to_approve;
  if not exists (select 1 from public.lb_catch_approval where catch_id = to_approve) then
    raise exception 'Admin approval insert failed';
  end if;
  update public.catches set admin_excluded = true where id = to_reject;
  if not exists (select 1 from public.catches where id = to_reject and admin_excluded) then
    raise exception 'Admin reject (admin_excluded) failed';
  end if;
end;
$$;

reset role;
select set_config('request.jwt.claims', '', true);

do $$
begin
  update public.catches set length = 18 where id = '23100000-0000-4000-8002-000000000001';
  if not exists (select 1 from public.catches where id = '23100000-0000-4000-8002-000000000001' and length = 18) then
    raise exception 'SQL Editor (auth.uid() null) should bypass the review lock';
  end if;
end;
$$;

rollback;
