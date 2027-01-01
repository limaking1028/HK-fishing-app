-- 測試庫 qyijyrcbzalvqiautvjf 用。必須喺 v230 之後套用。
-- 正式庫 lucizjohiycxdynrkjus 要主人另一次批准，而家唔好跑。
-- 伺服器端鎖定 pending／approved／rejected：普通用戶唔可以改重量、長度、磅相。
-- 可重複執行。唔改 RLS、唔刪資料、唔改欄位。
-- 管理員（is_admin）同 SQL Editor（auth.uid() 為 null）完全繞過，批准／拒絕流程唔受影響。
-- 本函數只掛 BEFORE UPDATE；DELETE 仍由 catches_delete_own（user_id = auth.uid()）決定。
-- 舊版 v217／1.0.2：新增、刪除、同值更新、改 spot／method 等非補資料欄仍然得；
-- 窗口內改「審核中／已上榜／已拒絕」嘅重量／長度／磅相會收到 catch_review_locked（預期）。

begin;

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

    -- 審核中／已上榜／審核未通過：窗口內亦唔准改補資料欄。
    if (new.weight is distinct from old.weight
        or new.weight_kg is distinct from old.weight_kg
        or new.weight_input is distinct from old.weight_input
        or new.weight_unit is distinct from old.weight_unit
        or new.length is distinct from old.length
        or new.proof_path is distinct from old.proof_path)
       and (
         old.admin_excluded
         or (
           old.leaderboard_eligible
           and old.proof_path is not null and length(trim(old.proof_path)) > 0
           and (
             (old.weight_kg is not null and old.weight_kg > 0)
             or (old.weight is not null and old.weight > 0)
           )
         )
         or exists (
           select 1 from public.lb_catch_approval a
            where a.catch_id = old.id
              and a.species = old.species
              and a.weight_kg = old.weight_kg
              and a.proof_path = old.proof_path
              and a.photo_url is not distinct from old.photo_url
         )
       ) then
      raise exception 'catch_review_locked';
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

commit;
