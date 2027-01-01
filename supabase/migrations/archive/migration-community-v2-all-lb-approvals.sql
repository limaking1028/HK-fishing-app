-- 只可由主人批准後套用。
-- 依賴 migration-community-v2-limits-and-lb-notify.sql。
-- 補齊全部 3 種排行榜審核通過觸發器（重量王者 lb_catch_approval、品種王者 lb_species_review、大量魚獲 lb_review）：
--   1) 發送 App 內鈴鐺通知（community_notifications, kind = 'lb_approved'）
--   2) 重量王者／品種王者同步於釣港圈自動發出「🏆 上榜喜報」帖文（不顯示釣點、每條魚獲只出一次）
begin;

-- 允許同一條魚獲喺不同榜單（重量王者 / 品種王者）各自發一次審核通過通知
drop index if exists public.community_notifications_lb_approved_once;
create unique index if not exists community_notifications_lb_approved_once
  on public.community_notifications (user_id, lb_board, lb_target) where kind = 'lb_approved';

-- 1) 重量王者審核通過（INSERT OR UPDATE）
drop trigger if exists community_on_lb_approved on public.lb_catch_approval;
create trigger community_on_lb_approved after insert or update on public.lb_catch_approval
  for each row execute function public.community_on_lb_approved();

-- 2) 品種王者審核通過（lb_species_review, status = 'approved'）
create or replace function public.community_on_species_approved()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_catch public.catches%rowtype;
  v_kg numeric;
  v_kg_txt text;
  v_meta text;
  v_caption text;
begin
  if new.status <> 'approved' then return new; end if;
  if tg_op = 'UPDATE' and old.status = 'approved' then return new; end if;

  select * into v_catch
  from public.catches c
  where c.id = new.catch_id and not c.is_test and not c.admin_excluded;
  if not found or v_catch.user_id is null then return new; end if;

  v_kg := coalesce(v_catch.weight_kg, round(v_catch.weight::numeric * 0.60479, 3));
  v_kg_txt := case when v_kg is not null and v_kg > 0 then to_char(v_kg, 'FM999990.##') || ' 公斤' else '' end;
  v_meta := trim(concat_ws(' · ', nullif(new.species, ''), '品種王者'));

  -- A) 發送 App 內鈴鐺通知
  insert into public.community_notifications (user_id, actor_id, kind, lb_board, lb_target, lb_meta)
  values (v_catch.user_id, coalesce(new.reviewed_by, v_catch.user_id), 'lb_approved', 'species', new.catch_id, nullif(v_meta, ''))
  on conflict do nothing;

  -- B) 自動發釣港圈「上榜喜報」帖文（不顯示釣點、每條魚獲最多出一次）
  if public.community_account_visible(v_catch.user_id)
     and not exists (select 1 from public.community_posts p where p.catch_id = v_catch.id and p.deleted_at is null) then
    v_caption := '🏆 通過品種王者審核！解鎖新魚種【' || coalesce(nullif(new.species, ''), '魚種') || '】';
    insert into public.community_posts
      (catch_id, user_id, category, caption, photo_url, species, weight_kg, length_cm, public_area, tags, only_me)
    values (
      v_catch.id,
      v_catch.user_id,
      '魚獲分享',
      left(v_caption, 100),
      v_catch.photo_url,
      v_catch.species,
      v_kg,
      nullif(v_catch.length, 0),
      null,
      array['魚獲分享', '上榜喜報'],
      false
    )
    on conflict do nothing;
  end if;

  return new;
end;
$$;
revoke execute on function public.community_on_species_approved() from public, anon, authenticated;

do $$
begin
  if to_regclass('public.lb_species_review') is not null then
    drop trigger if exists community_on_species_approved on public.lb_species_review;
    create trigger community_on_species_approved after insert or update on public.lb_species_review
      for each row execute function public.community_on_species_approved();
  end if;
end $$;

-- 3) 大量魚獲審核通過（lb_review, status = 'approved'）
create or replace function public.community_on_bulk_approved()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid;
  v_meta text;
begin
  if new.status <> 'approved' then return new; end if;
  if tg_op = 'UPDATE' and old.status = 'approved' then return new; end if;

  select t.user_id into v_user
  from public.fishing_trips t
  where t.id = new.trip_id;
  if v_user is null then return new; end if;

  v_meta := trim(concat_ws(' · ', nullif(new.species, ''), '數量王者'));

  insert into public.community_notifications (user_id, actor_id, kind, lb_board, lb_target, lb_meta)
  values (v_user, coalesce(auth.uid(), v_user), 'lb_approved', 'quantity', new.trip_id, nullif(v_meta, ''))
  on conflict do nothing;

  return new;
end;
$$;
revoke execute on function public.community_on_bulk_approved() from public, anon, authenticated;

do $$
begin
  if to_regclass('public.lb_review') is not null then
    drop trigger if exists community_on_bulk_approved on public.lb_review;
    create trigger community_on_bulk_approved after insert or update on public.lb_review
      for each row execute function public.community_on_bulk_approved();
  end if;
end $$;

commit;
