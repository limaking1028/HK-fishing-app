-- 釣港：回退漁具店／船家名錄 v1（會刪除商戶資料）
-- 只可由主人批准後喺測試庫 qyijyrcbzalvqiautvjf 執行。
-- 正式庫 lucizjohiycxdynrkjus 未獲另一次批准前唔准套用。Codex 唔准執行。
-- 有商戶相片時，先備份所需資料，再喺 Storage Dashboard 清空 merchant-photos。

begin;

do $$
begin
  if exists (select 1 from storage.objects where bucket_id = 'merchant-photos') then
    raise exception 'Empty the merchant-photos bucket via the Storage API or Dashboard before rollback';
  end if;
end;
$$;

drop policy if exists merchants_admin_photos on storage.objects;
delete from storage.buckets where id = 'merchant-photos';
drop table if exists public.merchants;
drop function if exists public.merchants_touch_updated_at();

commit;
