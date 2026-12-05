-- TEST only (qyijyrcbzalvqiautvjf). Requires migration-community-v1.sql.
begin;

-- Object names are relative to community-story-covers. Reject URLs and traversal.
create function public.community_story_photos_valid(p_photos jsonb)
returns boolean language sql immutable strict set search_path = '' as $$
  select case when jsonb_typeof(p_photos) = 'array' then
    jsonb_array_length(p_photos) <= 6 and not exists (
      select 1 from jsonb_array_elements(p_photos) photo
      where case when jsonb_typeof(photo) = 'object'
            then (photo - array['path','caption']) <> '{}'::jsonb else true end
        or jsonb_typeof(photo->'path') is distinct from 'string'
        or photo->>'path' = '' or photo->>'path' ~ '^[[:space:]]|[[:space:]]$'
        or photo->>'path' ~ '(^/|/$|//|(^|/)\.{1,2}(/|$)|[[:cntrl:]:%?#])'
        or strpos(photo->>'path', chr(92)) > 0
        or (photo ? 'caption' and jsonb_typeof(photo->'caption') is distinct from 'string')
        or char_length(photo->>'caption') > 200
    ) else false end;
$$;
revoke all on function public.community_story_photos_valid(jsonb) from public, anon, authenticated;

alter table public.community_stories add column photos jsonb not null default '[]'::jsonb
  constraint community_stories_photos_valid check (public.community_story_photos_valid(photos));

-- community_story(uuid) and community_admin_page(integer) serialize the full row.
-- The public card list needs only the cover. Keep its payload and issue numbering intact.
-- The editor also uses the v1 community_admin_unpublish(uuid) RPC unchanged.
create function public.community_admin_story_list()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or not public.is_admin() then raise exception 'COMMUNITY_UNAVAILABLE'; end if;
  return (select coalesce(jsonb_agg(to_jsonb(s) order by s.created_at desc, s.id), '[]'::jsonb)
    from public.community_stories s);
end;
$$;
revoke all on function public.community_admin_story_list() from public, anon, authenticated;
grant execute on function public.community_admin_story_list() to authenticated;

create or replace function public.community_admin_story_save(p_story jsonb, p_id uuid default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_story public.community_stories;
  v_cover text := nullif(p_story->>'cover_path', '');
begin
  if auth.uid() is null or not public.is_admin() then raise exception 'COMMUNITY_UNAVAILABLE'; end if;
  if v_cover is not null and not exists (
    select 1 from storage.objects o where o.bucket_id = 'community-story-covers' and o.name = v_cover
  ) then raise exception 'COMMUNITY_COVER_MISSING'; end if;

  -- Serialize featured changes so a concurrent publication cannot leave two featured stories.
  perform pg_advisory_xact_lock(hashtextextended('community-featured-story', 0));
  if p_id is not null then
    select * into v_story from public.community_stories where id = p_id for update;
    if not found then raise exception 'COMMUNITY_UNAVAILABLE'; end if;
  else
    v_story.id := gen_random_uuid();
    v_story.created_at := now();
  end if;

  -- Older editors omit photos. Preserve the existing array on their updates.
  v_story.photos := coalesce(p_story->'photos', v_story.photos, '[]'::jsonb);
  if not public.community_story_photos_valid(v_story.photos) then raise exception 'COMMUNITY_BAD_PHOTOS'; end if;
  if exists (
    select 1 from jsonb_array_elements(v_story.photos) photo
    where not exists (select 1 from storage.objects o
      where o.bucket_id = 'community-story-covers' and o.name = photo->>'path')
  ) then raise exception 'COMMUNITY_PHOTO_MISSING'; end if;
  v_story.title := btrim(p_story->>'title');
  v_story.category := p_story->>'category';
  v_story.cover_path := v_cover;
  v_story.author_nickname := btrim(p_story->>'author_nickname');
  v_story.body := btrim(p_story->>'body');
  v_story.pull_quote := nullif(btrim(p_story->>'pull_quote'), '');
  v_story.species := nullif(btrim(p_story->>'species'), '');
  v_story.weight_kg := (p_story->>'weight_kg')::numeric;
  v_story.public_area := public.community_public_area(p_story->>'public_area', p_story->>'public_area');
  v_story.method := nullif(btrim(p_story->>'method'), '');
  v_story.qa := coalesce(p_story->'qa', '[]'::jsonb);
  if jsonb_typeof(v_story.qa) <> 'array' then raise exception 'COMMUNITY_BAD_QA'; end if;
  if exists (select 1 from jsonb_array_elements(v_story.qa) q
    where nullif(btrim(q->>'question'), '') is null or nullif(btrim(q->>'answer'), '') is null) then
    raise exception 'COMMUNITY_BAD_QA';
  end if;
  v_story.is_featured := coalesce((p_story->>'is_featured')::boolean, false);
  v_story.is_published := coalesce((p_story->>'is_published')::boolean, false);
  if v_story.is_published then
    if v_cover is null then raise exception 'COMMUNITY_COVER_MISSING'; end if;
    v_story.published_at := coalesce(v_story.published_at, now());
    if v_story.is_featured then
      update public.community_stories set is_featured = false where is_published and is_featured and id <> v_story.id;
    end if;
  end if;

  insert into public.community_stories select (v_story).*
  on conflict (id) do update set
    title = excluded.title, category = excluded.category, cover_path = excluded.cover_path,
    author_nickname = excluded.author_nickname, body = excluded.body, pull_quote = excluded.pull_quote,
    species = excluded.species, weight_kg = excluded.weight_kg, public_area = excluded.public_area,
    method = excluded.method, photos = excluded.photos, qa = excluded.qa, is_featured = excluded.is_featured,
    is_published = excluded.is_published, published_at = excluded.published_at;
  return v_story.id;
end;
$$;

-- v1 already limits INSERT/DELETE to is_admin(). Its published-read and
-- admin-delete policies both use this predicate, including for inline photos.
create or replace function public.community_cover_published(p_path text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.community_stories s where s.is_published and
    (s.cover_path = p_path or s.photos @> jsonb_build_array(jsonb_build_object('path', p_path))));
$$;

commit;
