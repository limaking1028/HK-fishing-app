-- 還原 draft-catch-review-lock.sql，恢復 v230 嘅 catches_lock_supplement（冇審核狀態鎖）。
-- 函數主體同 repo migration-v230-post-trip-weight.sql 第 23–56 行一致。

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
