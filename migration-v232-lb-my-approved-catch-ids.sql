-- 測試庫 qyijyrcbzalvqiautvjf 用。「已上榜」唯讀 RPC。
-- 正式庫 lucizjohiycxdynrkjus 要主人另一次批准，而家唔好跑。
-- 只回傳而家登入者自己、同 lb_catch_approval 對得上嘅魚獲 ID（冇座標、魚種、相片）。
-- SECURITY DEFINER 但用 auth.uid() 過濾；未登入回傳空陣列。可重複執行。

begin;

create or replace function public.lb_my_approved_catch_ids()
returns uuid[]
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(array_agg(c.id), '{}'::uuid[])
    from public.catches c
    join public.lb_catch_approval a
      on a.catch_id = c.id
     and a.species = c.species
     and a.weight_kg = c.weight_kg
     and a.proof_path = c.proof_path
     and a.photo_url is not distinct from c.photo_url
   where c.user_id = auth.uid();
$$;

revoke all on function public.lb_my_approved_catch_ids() from public, anon;
grant execute on function public.lb_my_approved_catch_ids() to authenticated;

commit;
