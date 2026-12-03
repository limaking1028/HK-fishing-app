-- 社群 v1。只可由主人批准後喺測試庫 qyijyrcbzalvqiautvjf 套用。
-- 正式庫 lucizjohiycxdynrkjus 要另一次批准。Codex 唔准執行。
-- 依賴現有 catches、founders、founders_excluded、user_blocks、is_admin、is_banned、name_has_banned。
begin;

create function public.community_public_area(p_spot text, p_area text)
returns text language sql immutable set search_path = '' as $$
  select case
    when spot = '秘點' then '秘點'
    when p_area in ('中西區','灣仔','東區','南區','油尖旺','深水埗','九龍城','黃大仙','觀塘',
                    '荃灣','屯門','元朗','北區','大埔','西貢','沙田','葵青','離島') then p_area
    when spot in ('魚排','碼頭','離島','馬灣','大澳','石澳','大美督','港珠橋墩','流浮山蠔排','其他') then spot
    else '香港'
  end
  from (select btrim(split_part(p_spot, '（', 1)) spot) s;
$$;

create table public.community_posts (
  id uuid primary key default gen_random_uuid(),
  catch_id uuid not null references public.catches(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  species text not null,
  weight_kg numeric,
  public_area text not null check (public_area = public.community_public_area(public_area, public_area)),
  caption text check (char_length(caption) <= 50),
  photo_url text not null,
  created_at timestamptz not null default now(),
  deleted_at timestamptz
);
create unique index community_posts_active_catch on public.community_posts (catch_id) where deleted_at is null;
create index community_posts_feed on public.community_posts (created_at desc, id desc) where deleted_at is null;

create table public.community_stories (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(btrim(title)) between 1 and 120),
  category text not null check (category in ('難忘魚獲','出海經歷','新手成長','釣魚心得')),
  cover_path text,
  author_nickname text not null check (char_length(btrim(author_nickname)) between 1 and 50),
  published_at timestamptz,
  body text not null check (length(btrim(body)) > 0),
  pull_quote text,
  species text,
  weight_kg numeric check (weight_kg >= 0),
  public_area text not null check (public_area = public.community_public_area(public_area, public_area)),
  method text,
  qa jsonb not null default '[]'::jsonb check (jsonb_typeof(qa) = 'array'),
  is_featured boolean not null default false,
  is_published boolean not null default false,
  created_at timestamptz not null default now(),
  check (not is_published or (published_at is not null and cover_path is not null))
);
create unique index community_one_featured on public.community_stories (is_featured) where is_featured and is_published;
create index community_stories_cover on public.community_stories (cover_path) where is_published;

create table public.community_comments (
  id uuid primary key default gen_random_uuid(),
  post_id uuid references public.community_posts(id) on delete cascade,
  story_id uuid references public.community_stories(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  body text not null check (char_length(body) <= 50 and btrim(body) <> ''),
  created_at timestamptz not null default now(),
  deleted_at timestamptz,
  check (num_nonnulls(post_id, story_id) = 1)
);
create index community_comments_post on public.community_comments (post_id, created_at desc, id desc) where deleted_at is null and post_id is not null;
create index community_comments_story on public.community_comments (story_id, created_at desc, id desc) where deleted_at is null and story_id is not null;

create table public.community_likes (
  user_id uuid not null references auth.users(id) on delete cascade,
  post_id uuid references public.community_posts(id) on delete cascade,
  story_id uuid references public.community_stories(id) on delete cascade,
  check (num_nonnulls(post_id, story_id) = 1),
  unique (post_id, user_id),
  unique (story_id, user_id)
);

create table public.community_reports (
  id uuid primary key default gen_random_uuid(),
  reporter_id uuid not null references auth.users(id) on delete cascade,
  post_id uuid references public.community_posts(id) on delete cascade,
  comment_id uuid references public.community_comments(id) on delete cascade,
  reason text not null check (reason in ('spam','offensive','fake','photo','other')),
  status text not null default 'open' check (status in ('open','resolved','dismissed')),
  created_at timestamptz not null default now(),
  handled_at timestamptz,
  check (num_nonnulls(post_id, comment_id) = 1)
);
create unique index community_open_post_reports on public.community_reports (reporter_id, post_id) where status = 'open' and post_id is not null;
create unique index community_open_comment_reports on public.community_reports (reporter_id, comment_id) where status = 'open' and comment_id is not null;
create index community_reports_queue on public.community_reports (created_at, id) where status = 'open';

alter table public.community_posts enable row level security;
alter table public.community_stories enable row level security;
alter table public.community_comments enable row level security;
alter table public.community_likes enable row level security;
alter table public.community_reports enable row level security;
-- Client reads and writes go through the RPCs below. Raw rows include account IDs and moderation data.
revoke all on public.community_posts, public.community_stories, public.community_comments,
  public.community_likes, public.community_reports from public, anon, authenticated;

create function public.community_account_visible(p_user uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null and p_user is not null
    and not public.is_banned(p_user)
    and not exists (select 1 from public.founders_excluded e where e.user_id = p_user)
    and not exists (select 1 from public.user_blocks b
      where (b.blocker_id = auth.uid() and b.blocked_id = p_user)
         or (b.blocker_id = p_user and b.blocked_id = auth.uid()));
$$;

create function public.community_post_visible(p_post public.community_posts)
returns boolean language sql stable security definer set search_path = '' as $$
  select p_post.deleted_at is null and public.community_account_visible(p_post.user_id)
    and exists (select 1 from public.catches c where c.id = p_post.catch_id and c.user_id = p_post.user_id
      and not c.is_test and not c.admin_excluded);
$$;

create function public.community_target_visible(p_kind text, p_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select case p_kind
    when 'post' then exists (select 1 from public.community_posts p where p.id = p_id and public.community_post_visible(p))
    when 'story' then auth.uid() is not null and exists
      (select 1 from public.community_stories s where s.id = p_id and s.is_published)
    else false
  end;
$$;

create function public.community_comments_page(p_kind text, p_id uuid, p_offset integer default 0, p_admin boolean default false)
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

create function public.community_discussion(p_kind text, p_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'likes', (select count(*) from public.community_likes l
      where (case p_kind when 'post' then l.post_id else l.story_id end) = p_id
        and public.community_account_visible(l.user_id)),
    'liked', exists (select 1 from public.community_likes l where l.user_id = auth.uid()
      and (case p_kind when 'post' then l.post_id else l.story_id end) = p_id),
    'comment_count', (select count(*) from public.community_comments c
      where (case p_kind when 'post' then c.post_id else c.story_id end) = p_id
        and c.deleted_at is null and public.community_account_visible(c.user_id)),
    'comments', coalesce((select jsonb_agg(details order by created_at desc, id desc) from (
      select c.created_at, c.id, jsonb_build_object('id', c.id, 'body', c.body, 'created_at', c.created_at,
        'name', coalesce(u.display_name, '釣友'), 'mine', c.user_id = auth.uid(),
        'can_delete', c.user_id = auth.uid() or public.is_admin()) details
      from public.community_comments c left join public.users u on u.id = c.user_id
      where (case p_kind when 'post' then c.post_id else c.story_id end) = p_id
        and c.deleted_at is null and public.community_account_visible(c.user_id)
      order by c.created_at desc, c.id desc limit 2
    ) latest), '[]'::jsonb)
  ) where public.community_target_visible(p_kind, p_id);
$$;

create function public.community_feed(p_before timestamptz default null, p_before_id uuid default null)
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

create function public.community_story_list()
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', s.id, 'title', s.title, 'category', s.category, 'cover_path', s.cover_path, 'author_nickname', s.author_nickname,
    'published_at', s.published_at, 'is_featured', s.is_featured
  ) order by s.is_featured desc, s.published_at desc, s.id), '[]'::jsonb)
  from public.community_stories s where auth.uid() is not null and s.is_published;
$$;

create function public.community_story(p_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select to_jsonb(s) || jsonb_build_object('discussion', public.community_discussion('story', s.id))
  from public.community_stories s where s.id = p_id and public.community_target_visible('story', s.id);
$$;

create function public.community_shared_catches(p_ids uuid[])
returns uuid[] language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(p.catch_id), '{}'::uuid[]) from public.community_posts p
  where p.user_id = auth.uid() and p.catch_id = any(p_ids) and p.deleted_at is null;
$$;

create function public.community_check_text(p_text text)
returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if char_length(p_text) > 50 then raise exception 'COMMUNITY_TOO_LONG'; end if;
  if public.name_has_banned(p_text) then raise exception 'COMMUNITY_BANNED_TEXT'; end if;
end;
$$;

create function public.community_publish(p_catch uuid, p_caption text default null)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  v_me uuid := auth.uid();
  v_caption text := nullif(btrim(p_caption), '');
  v_inserted uuid;
begin
  if not public.community_account_visible(v_me) then raise exception 'COMMUNITY_UNAVAILABLE'; end if;
  perform public.community_check_text(v_caption);

  insert into public.community_posts (catch_id, user_id, species, weight_kg, public_area, caption, photo_url)
  select c.id, c.user_id, c.species, coalesce(c.weight_kg, round(c.weight::numeric * 0.60479, 3)),
    public.community_public_area(c.spot, c.spot_area), v_caption, c.photo_url
  from public.catches c
  where c.id = p_catch and c.user_id = v_me and not c.is_test and not c.admin_excluded
    and c.photo_url ~ ('^https://[a-z0-9]+[.]supabase[.]co/storage/v1/object/public/catch-photos/' ||
                     v_me::text || '/[a-zA-Z0-9_./-]+$')
  on conflict (catch_id) where deleted_at is null do nothing returning id into v_inserted;
  if v_inserted is not null then return true; end if;
  if exists (select 1 from public.community_posts p where p.catch_id = p_catch and p.user_id = v_me and p.deleted_at is null) then return false; end if;
  raise exception 'COMMUNITY_CATCH_UNAVAILABLE';
end;
$$;

create function public.community_set_like(p_kind text, p_id uuid, p_liked boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare v_me uuid := auth.uid();
begin
  if not public.community_account_visible(v_me) or not public.community_target_visible(p_kind, p_id) then
    raise exception 'COMMUNITY_UNAVAILABLE';
  end if;
  if p_liked then
    insert into public.community_likes (user_id, post_id, story_id)
    values (v_me, case when p_kind = 'post' then p_id end, case when p_kind = 'story' then p_id end)
    on conflict do nothing;
  else
    delete from public.community_likes l where l.user_id = v_me
      and (case p_kind when 'post' then l.post_id else l.story_id end) = p_id;
  end if;
end;
$$;

create function public.community_add_comment(p_kind text, p_id uuid, p_body text)
returns void language plpgsql security definer set search_path = '' as $$
declare v_me uuid := auth.uid();
begin
  if not public.community_account_visible(v_me) or not public.community_target_visible(p_kind, p_id) then
    raise exception 'COMMUNITY_UNAVAILABLE';
  end if;
  p_body := nullif(btrim(p_body), '');
  if p_body is null then raise exception 'COMMUNITY_EMPTY_COMMENT'; end if;
  perform public.community_check_text(p_body);
  insert into public.community_comments (user_id, post_id, story_id, body)
  values (v_me, case when p_kind = 'post' then p_id end, case when p_kind = 'story' then p_id end, p_body);
end;
$$;

create function public.community_moderate(p_action text, p_kind text, p_id uuid, p_reason text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_me uuid := auth.uid();
  v_actor uuid;
  v_post uuid;
  v_story uuid;
  v_deleted timestamptz;
begin
  if v_me is null or public.is_banned(v_me) then raise exception 'COMMUNITY_UNAVAILABLE'; end if;
  if p_action = 'dismiss' and p_kind = 'report' and public.is_admin() then
    update public.community_reports set status = 'dismissed', handled_at = now() where id = p_id and status = 'open';
    return;
  end if;

  if p_kind = 'post' then
    select user_id, id, deleted_at into v_actor, v_post, v_deleted from public.community_posts where id = p_id;
  elsif p_kind = 'comment' then
    select user_id, post_id, story_id, deleted_at into v_actor, v_post, v_story, v_deleted from public.community_comments where id = p_id;
  end if;
  if v_actor is null then raise exception 'COMMUNITY_UNAVAILABLE'; end if;

  if p_action = 'delete' and (v_me = v_actor or public.is_admin()) then
    if p_kind = 'post' then
      update public.community_posts set deleted_at = now() where id = p_id and deleted_at is null;
    else
      update public.community_comments set deleted_at = now() where id = p_id and deleted_at is null;
    end if;
    update public.community_reports set status = 'resolved', handled_at = now()
    where status = 'open' and
      ((p_kind = 'comment' and comment_id = p_id) or
       (p_kind = 'post' and (post_id = p_id or comment_id in (select id from public.community_comments where post_id = p_id))));
    return;
  end if;

  if v_me = v_actor or v_deleted is not null or not public.community_account_visible(v_actor)
    or not public.community_target_visible(case when v_post is null then 'story' else 'post' end, coalesce(v_post, v_story)) then
    raise exception 'COMMUNITY_UNAVAILABLE';
  end if;

  if p_action = 'block' then
    insert into public.user_blocks (blocker_id, blocked_id) values (v_me, v_actor) on conflict do nothing;
  elsif p_action = 'report' then
    perform pg_advisory_xact_lock(hashtextextended('community-report:' || v_me::text, 0));
    if (select count(*) from public.community_reports r where r.reporter_id = v_me and r.created_at > now() - interval '1 day') >= 20 then
      raise exception 'COMMUNITY_REPORT_LIMIT';
    end if;
    insert into public.community_reports (reporter_id, post_id, comment_id, reason)
    values (v_me, case when p_kind = 'post' then p_id end, case when p_kind = 'comment' then p_id end, p_reason)
    on conflict do nothing;
  else
    raise exception 'COMMUNITY_UNAVAILABLE';
  end if;
end;
$$;

-- Realtime sends a generic invalidation only. Visible rows still come from community_feed.
create policy community_realtime_receive on realtime.messages for select to authenticated
  using (extension = 'broadcast' and (select realtime.topic()) = 'community-v1');

create function public.community_post_removed()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform realtime.send('{}'::jsonb, 'post-removed', 'community-v1', true);
  return null;
end;
$$;
create trigger community_post_removed after update of deleted_at on public.community_posts
  for each row when (old.deleted_at is null and new.deleted_at is not null)
  execute function public.community_post_removed();

create function public.community_visible_posts(p_ids uuid[])
returns uuid[] language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(p.id), '{}'::uuid[]) from public.community_posts p
  where p.id = any(p_ids) and public.community_post_visible(p);
$$;

create function public.community_admin_page(p_post_offset integer default 0)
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

create function public.community_admin_story_save(p_story jsonb, p_id uuid default null)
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

create function public.community_admin_unpublish(p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null or not public.is_admin() then raise exception 'COMMUNITY_UNAVAILABLE'; end if;
  update public.community_stories set is_published = false where id = p_id;
end;
$$;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('community-story-covers', 'community-story-covers', false, 10485760,
  array['image/jpeg','image/png','image/webp'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

create function public.community_cover_published(p_path text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.community_stories s where s.cover_path = p_path and s.is_published);
$$;
create policy community_covers_published on storage.objects for select to anon, authenticated
  using (bucket_id = 'community-story-covers' and public.community_cover_published(name));
create policy community_covers_admin_read on storage.objects for select to authenticated
  using (bucket_id = 'community-story-covers' and public.is_admin());
create policy community_covers_admin_upload on storage.objects for insert to authenticated
  with check (bucket_id = 'community-story-covers' and public.is_admin());
create policy community_covers_admin_delete on storage.objects for delete to authenticated
  using (bucket_id = 'community-story-covers' and public.is_admin() and not public.community_cover_published(name));

revoke all on function public.community_public_area(text, text),
  public.community_account_visible(uuid), public.community_post_visible(public.community_posts),
  public.community_target_visible(text, uuid), public.community_check_text(text),
  public.community_feed(timestamptz, uuid), public.community_discussion(text, uuid),
  public.community_comments_page(text, uuid, integer, boolean), public.community_story_list(),
  public.community_story(uuid), public.community_shared_catches(uuid[]), public.community_publish(uuid, text),
  public.community_set_like(text, uuid, boolean), public.community_add_comment(text, uuid, text),
  public.community_moderate(text, text, uuid, text), public.community_admin_page(integer),
  public.community_admin_story_save(jsonb, uuid), public.community_admin_unpublish(uuid),
  public.community_cover_published(text), public.community_post_removed(), public.community_visible_posts(uuid[]) from public, anon, authenticated;

grant execute on function public.community_feed(timestamptz, uuid), public.community_discussion(text, uuid),
  public.community_comments_page(text, uuid, integer, boolean), public.community_story_list(),
  public.community_story(uuid), public.community_shared_catches(uuid[]), public.community_publish(uuid, text),
  public.community_set_like(text, uuid, boolean), public.community_add_comment(text, uuid, text),
  public.community_moderate(text, text, uuid, text), public.community_admin_page(integer),
  public.community_admin_story_save(jsonb, uuid), public.community_admin_unpublish(uuid),
  public.community_visible_posts(uuid[]) to authenticated;
grant execute on function public.community_cover_published(text) to anon, authenticated;

commit;
