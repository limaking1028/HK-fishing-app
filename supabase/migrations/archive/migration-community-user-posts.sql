-- 只可由主人批准後套用。
-- 依賴社群 v1。新動態以 category 區分，舊魚獲分享沿用原有欄位及 RPC。
begin;

alter table public.community_posts
  alter column catch_id drop not null,
  alter column species drop not null,
  alter column public_area drop not null,
  alter column photo_url drop not null,
  drop constraint community_posts_caption_check,
  add column category text check (category in ('魚獲分享','釣魚日常','釣具分享','釣魚交流')),
  add column only_me boolean not null default false,
  add column length_cm numeric,
  add column photo_paths text[] not null default '{}',
  add column tags text[] not null default '{}',
  add constraint community_posts_caption_check
    check (char_length(caption) <= case when category is null then 50 else 500 end),
  add constraint community_posts_legacy_required check (category is not null or
    (catch_id is not null and species is not null and public_area is not null and photo_url is not null));

create index community_posts_photo_paths on public.community_posts using gin (photo_paths)
  where deleted_at is null and category is not null;

-- 關聯魚獲只保留三項摘要，新動態無須佔用舊魚獲分享嘅唯一索引。
create or replace function public.community_post_visible(p_post public.community_posts)
returns boolean language sql stable security definer set search_path = '' as $$
  select p_post.deleted_at is null and public.community_account_visible(p_post.user_id)
    and case when p_post.category is not null then
      not p_post.only_me or p_post.user_id = auth.uid()
    else exists (select 1 from public.catches c where c.id = p_post.catch_id and c.user_id = p_post.user_id
      and not c.is_test and not c.admin_excluded) end;
$$;

create function public.community_feed(p_before timestamptz, p_before_id uuid, p_mine boolean)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(row_data order by created_at desc, id desc), '[]'::jsonb)
  from (
    select p.created_at, p.id, jsonb_build_object(
      'id', p.id, 'species', p.species, 'weight_kg', p.weight_kg, 'public_area', p.public_area,
      'caption', p.caption, 'photo_url', p.photo_url, 'created_at', p.created_at,
      'category', p.category, 'length_cm', p.length_cm, 'photo_paths', p.photo_paths,
      'tags', p.tags, 'only_me', p.only_me,
      'name', coalesce(u.display_name, '釣友'), 'avatar', u.avatar, 'founder_no', f.no,
      'mine', p.user_id = auth.uid(), 'discussion', public.community_discussion('post', p.id)
    ) row_data
    from public.community_posts p
    left join public.users u on u.id = p.user_id
    left join public.founders f on f.user_id = p.user_id
    where p.deleted_at is null and public.community_post_visible(p)
      and case when p_mine then p.user_id = auth.uid() else not p.only_me end
      and (p_before is null or (p.created_at, p.id) < (p_before, p_before_id))
    order by p.created_at desc, p.id desc limit 20
  ) page;
$$;

revoke all on function public.community_feed(timestamptz, uuid, boolean) from public, anon, authenticated;
grant execute on function public.community_feed(timestamptz, uuid, boolean) to authenticated;

create or replace function public.community_feed(p_before timestamptz default null, p_before_id uuid default null)
returns jsonb language sql stable security definer set search_path = '' as $$
  select public.community_feed(p_before, p_before_id, false);
$$;

create or replace function public.community_comments_page(p_kind text, p_id uuid, p_offset integer default 0, p_admin boolean default false)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(row_data order by created_at desc, id desc), '[]'::jsonb)
  from (
    select c.id, c.created_at, jsonb_build_object('id', c.id, 'body', c.body, 'created_at', c.created_at,
      'name', coalesce(u.display_name, '釣友'), 'mine', c.user_id = auth.uid(),
      'can_delete', c.user_id = auth.uid() or public.is_admin()) row_data
    from public.community_comments c left join public.users u on u.id = c.user_id
    where ((p_kind = 'post' and c.post_id = p_id) or (p_kind = 'story' and c.story_id = p_id))
      and c.deleted_at is null
      and case when p_admin then public.is_admin()
        and not exists (select 1 from public.community_posts p
          where p_kind = 'post' and p.id = p_id and p.only_me and p.user_id <> auth.uid())
               else public.community_target_visible(p_kind, p_id) and public.community_account_visible(c.user_id) end
    order by c.created_at desc, c.id desc
    offset greatest(p_offset, 0) limit 30
  ) page;
$$;

create or replace function public.community_admin_page(p_post_offset integer default 0)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or not public.is_admin() then raise exception 'COMMUNITY_UNAVAILABLE'; end if;
  return jsonb_build_object(
    'reports', coalesce((select jsonb_agg(to_jsonb(r) order by r.created_at, r.id) from (
      select r.id, r.created_at, r.reason, coalesce(p.id, c.id) target_id,
        case when p.id is not null then 'post' else 'comment' end kind,
        case when p.id is not null then concat_ws(' · ', p.species, p.public_area, p.caption) else c.body end content,
        p.photo_url, p.photo_paths, p.tags, coalesce(p.deleted_at, c.deleted_at) deleted_at
      from public.community_reports r left join public.community_posts p on p.id = r.post_id
        left join public.community_comments c on c.id = r.comment_id
        left join public.community_posts parent on parent.id = c.post_id
      where r.status = 'open' and not coalesce(p.only_me, parent.only_me, false)
      order by r.created_at, r.id limit 100
    ) r), '[]'::jsonb),
    'posts', coalesce((select jsonb_agg(to_jsonb(p) order by p.created_at desc, p.id desc) from (
      select p.id, p.created_at, p.species, p.public_area, p.caption, p.photo_url, p.photo_paths, p.tags
      from public.community_posts p where p.deleted_at is null and not p.only_me
      order by p.created_at desc, p.id desc offset greatest(p_post_offset, 0) limit 30
    ) p), '[]'::jsonb),
    'stories', coalesce((select jsonb_agg(to_jsonb(s) order by s.created_at desc, s.id) from public.community_stories s), '[]'::jsonb)
  );
end;
$$;

-- 沿用私人魚獲相片嘅用戶資料夾及 JPEG 上載方式。
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('community-post-photos', 'community-post-photos', false, 5242880, array['image/jpeg'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

create function public.community_post_photo_readable(p_path text)
returns boolean language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null and exists (select 1 from public.community_posts p
      where p.deleted_at is null and p.category is not null
        and p.photo_paths @> array[p_path]
        and ((public.community_account_visible(auth.uid()) and public.community_post_visible(p)) or
          (not p.only_me and public.is_admin()))
  );
$$;
revoke all on function public.community_post_photo_readable(text) from public, anon, authenticated;
grant execute on function public.community_post_photo_readable(text) to authenticated;

create policy community_post_photos_read on storage.objects for select to authenticated
  using (bucket_id = 'community-post-photos' and public.community_post_photo_readable(name));

create policy community_post_photos_upload on storage.objects for insert to authenticated
  with check (bucket_id = 'community-post-photos'
    and public.community_account_visible(auth.uid())
    and name ~ ('^' || auth.uid()::text || '/[0-9a-f-]{36}_[0-9a-f-]{36}[.]jpg$'));

create function public.community_post_photo_deletable(p_path text, p_owner text)
returns boolean language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null and (public.is_admin() or
    (p_owner = auth.uid()::text and split_part(p_path, '/', 1) = auth.uid()::text
      and not exists (select 1 from public.community_posts p
        where p.deleted_at is null and p.category is not null and p.photo_paths @> array[p_path])));
$$;
revoke all on function public.community_post_photo_deletable(text, text) from public, anon, authenticated;
grant execute on function public.community_post_photo_deletable(text, text) to authenticated;

-- Storage DELETE also needs SELECT. Limit this access to deletion requests.
create policy community_post_photos_delete_lookup on storage.objects for select to authenticated
  using (bucket_id = 'community-post-photos'
    and storage.allow_any_operation(array['storage.object.delete', 'storage.object.delete_many'])
    and public.community_post_photo_deletable(name, owner_id));

create policy community_post_photos_delete on storage.objects for delete to authenticated
  using (bucket_id = 'community-post-photos' and public.community_post_photo_deletable(name, owner_id));

create function public.community_check_text(p_text text, p_limit integer)
returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if char_length(p_text) > p_limit then raise exception 'COMMUNITY_TOO_LONG'; end if;
  if public.name_has_banned(p_text) then raise exception 'COMMUNITY_BANNED_TEXT'; end if;
end;
$$;
revoke all on function public.community_check_text(text, integer) from public, anon, authenticated;

create function public.community_publish_user_post(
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
  v_tag text;
begin
  if not public.community_account_visible(v_me) then raise exception 'COMMUNITY_UNAVAILABLE'; end if;
  if exists (select 1 from public.community_posts
    where id = p_id and user_id = v_me and category is not null and deleted_at is null) then return true; end if;
  if p_id is null or p_only_me is null or p_category is null or
    p_category not in ('魚獲分享','釣魚日常','釣具分享','釣魚交流') or
    (p_area is not null and p_area <> public.community_public_area(p_area, p_area)) or
    array_ndims(v_photos) > 1 or array_ndims(v_tags) > 1 or
    cardinality(v_photos) > 6 or cardinality(v_tags) > 5 or
    (v_body is null and cardinality(v_photos) = 0) then
    raise exception 'COMMUNITY_UNAVAILABLE';
  end if;

  perform public.community_check_text(v_body, 500);
  foreach v_tag in array v_tags loop
    if v_tag is null or char_length(v_tag) not between 1 and 10 or v_tag ~ '[[:space:]#]' then
      raise exception 'COMMUNITY_UNAVAILABLE';
    end if;
    perform public.community_check_text(v_tag);
  end loop;
  if (select count(distinct tag) from unnest(v_tags) tag) <> cardinality(v_tags) or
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
    nullif(v_catch.length, 0), p_area, v_tags, p_only_me)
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
