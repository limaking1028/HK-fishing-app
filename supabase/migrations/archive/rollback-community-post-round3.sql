-- 只可由主人批准後套用。
-- 依賴 migration-community-post-round2.sql。
-- 唔好喺正式庫套用。
begin;

drop policy if exists community_post_photos_upload on storage.objects;
create policy community_post_photos_upload on storage.objects for insert to authenticated
  with check (bucket_id = 'community-post-photos'
    and public.community_account_visible(auth.uid())
    and name ~ ('^' || auth.uid()::text || '/[0-9a-f-]{36}_[0-9a-f-]{36}[.]jpg$'));

drop function if exists public.community_post_photo_can_upload();

-- 保留 p_area 參數兼容舊呼叫。新動態一律唔儲存區域。
create or replace function public.community_publish_user_post(
  p_id uuid, p_category text, p_body text, p_photo_paths text[], p_catch uuid,
  p_area text, p_tags text[], p_only_me boolean
)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  v_me uuid := auth.uid();
  v_body text := nullif(btrim(p_body, E' \n\r\t'), '');
  v_photos text[] := coalesce(p_photo_paths, '{}');
  v_tags text[] := coalesce(p_tags, '{}');
  v_catch public.catches%rowtype;
begin
  if not public.community_account_visible(v_me) then raise exception 'COMMUNITY_UNAVAILABLE'; end if;
  if exists (select 1 from public.community_posts
    where id = p_id and user_id = v_me and category is not null and deleted_at is null) then return true; end if;
  if p_id is null or p_only_me is null or p_category is null or
    p_category not in ('魚獲分享','釣魚日常','釣魚交流') or
    array_ndims(v_photos) > 1 or array_ndims(v_tags) > 1 or
    cardinality(v_photos) > 4 or cardinality(v_tags) > 5 or
    (v_body is null and cardinality(v_photos) = 0) then
    raise exception 'COMMUNITY_UNAVAILABLE';
  end if;

  perform public.community_check_text(v_body, 50);
  if not (v_tags <@ array['船釣','岸釣','釣魚日常','技巧心得','其他']::text[]) or
    (select count(distinct tag) from unnest(v_tags) tag) <> cardinality(v_tags) or
    (select count(distinct path) from unnest(v_photos) path) <> cardinality(v_photos) or
    exists (select 1 from unnest(v_photos) path
      where path !~ ('^' || v_me::text || '/' || p_id::text || '_[0-9a-f-]{36}[.]jpg$')
        or not exists (select 1 from storage.objects o where o.bucket_id = 'community-post-photos'
          and o.name = path and o.owner_id = v_me::text)) then
    raise exception 'COMMUNITY_UNAVAILABLE';
  end if;

  if p_catch is not null then
    select * into v_catch from public.catches
    where id = p_catch and user_id = v_me and not is_test and not admin_excluded;
    if not found then raise exception 'COMMUNITY_CATCH_UNAVAILABLE'; end if;
  end if;

  insert into public.community_posts
    (id, user_id, category, caption, photo_paths, species, weight_kg, length_cm, public_area, tags, only_me)
  values (p_id, v_me, p_category, v_body, v_photos, v_catch.species,
    coalesce(v_catch.weight_kg, round(v_catch.weight::numeric * 0.60479, 3)),
    nullif(v_catch.length, 0), null, v_tags, p_only_me)
  on conflict (id) do nothing;
  if not exists (select 1 from public.community_posts
    where id = p_id and user_id = v_me and category is not null and deleted_at is null) then
    raise exception 'COMMUNITY_UNAVAILABLE';
  end if;
  return true;
end;
$$;
revoke all on function public.community_publish_user_post(uuid, text, text, text[], uuid, text, text[], boolean)
  from public, anon, authenticated;
grant execute on function public.community_publish_user_post(uuid, text, text, text[], uuid, text, text[], boolean)
  to authenticated;

commit;
