-- 只可由主人批准後套用。
-- 回退會永久移除新動態同相關留言、讚好及檢舉。先備份。
-- 私人相片須另經 Storage API 清理，避免由 SQL 移除物件記錄後遺留實體檔案。
begin;

drop policy if exists community_post_photos_delete_lookup on storage.objects;
drop policy if exists community_post_photos_delete on storage.objects;
drop function if exists public.community_post_photo_deletable(text, text);
drop policy if exists community_post_photos_upload on storage.objects;
drop policy if exists community_post_photos_read on storage.objects;
drop function if exists public.community_post_photo_readable(text);
drop function if exists public.community_publish_user_post(uuid, text, text, text[], uuid, text, text[], boolean);
drop function if exists public.community_check_text(text, integer);

create or replace function public.community_post_visible(p_post public.community_posts)
returns boolean language sql stable security definer set search_path = '' as $$
  select p_post.deleted_at is null and public.community_account_visible(p_post.user_id)
    and exists (select 1 from public.catches c where c.id = p_post.catch_id and c.user_id = p_post.user_id
      and not c.is_test and not c.admin_excluded);
$$;

create or replace function public.community_feed(p_before timestamptz default null, p_before_id uuid default null)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(row_data order by created_at desc, id desc), '[]'::jsonb)
  from (
    select p.created_at, p.id, jsonb_build_object(
      'id', p.id, 'species', p.species, 'weight_kg', p.weight_kg, 'public_area', p.public_area,
      'caption', p.caption, 'photo_url', p.photo_url, 'created_at', p.created_at,
      'name', coalesce(u.display_name, '釣友'), 'avatar', u.avatar, 'founder_no', f.no,
      'mine', p.user_id = auth.uid(), 'discussion', public.community_discussion('post', p.id)
    ) row_data
    from public.community_posts p
    left join public.users u on u.id = p.user_id
    left join public.founders f on f.user_id = p.user_id
    where p.deleted_at is null and public.community_post_visible(p)
      and (p_before is null or (p.created_at, p.id) < (p_before, p_before_id))
    order by p.created_at desc, p.id desc limit 20
  ) page;
$$;

drop function if exists public.community_feed(timestamptz, uuid, boolean);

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
        p.photo_url, coalesce(p.deleted_at, c.deleted_at) deleted_at
      from public.community_reports r left join public.community_posts p on p.id = r.post_id
        left join public.community_comments c on c.id = r.comment_id
      where r.status = 'open' order by r.created_at, r.id limit 100
    ) r), '[]'::jsonb),
    'posts', coalesce((select jsonb_agg(to_jsonb(p) order by p.created_at desc, p.id desc) from (
      select p.id, p.created_at, p.species, p.public_area, p.caption, p.photo_url
      from public.community_posts p where p.deleted_at is null
      order by p.created_at desc, p.id desc offset greatest(p_post_offset, 0) limit 30
    ) p), '[]'::jsonb),
    'stories', coalesce((select jsonb_agg(to_jsonb(s) order by s.created_at desc, s.id) from public.community_stories s), '[]'::jsonb)
  );
end;
$$;

do $$
begin
  if exists (select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'community_posts' and column_name = 'category') then
    delete from public.community_posts where category is not null;
  end if;
end;
$$;

drop index if exists public.community_posts_photo_paths;

alter table public.community_posts
  drop constraint if exists community_posts_legacy_required,
  drop constraint if exists community_posts_caption_check,
  drop column if exists category,
  drop column if exists only_me,
  drop column if exists length_cm,
  drop column if exists photo_paths,
  drop column if exists tags,
  alter column catch_id set not null,
  alter column species set not null,
  alter column public_area set not null,
  alter column photo_url set not null,
  add constraint community_posts_caption_check check (char_length(caption) <= 50);

-- 空 bucket 可即時移除，仍有檔案時保留私人 bucket，待 Storage API 清理。
delete from storage.buckets b where b.id = 'community-post-photos'
  and not exists (select 1 from storage.objects o where o.bucket_id = b.id);

commit;
