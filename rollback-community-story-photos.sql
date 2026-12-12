-- TEST only. Rolling back discards inline photo references and captions.
begin;

create or replace function public.community_cover_published(p_path text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.community_stories s where s.cover_path = p_path and s.is_published);
$$;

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
    method = excluded.method, qa = excluded.qa, is_featured = excluded.is_featured,
    is_published = excluded.is_published, published_at = excluded.published_at;
  return v_story.id;
end;
$$;

drop function if exists public.community_admin_story_list();
alter table public.community_stories drop column if exists photos;
drop function if exists public.community_story_photos_valid(jsonb);

commit;
