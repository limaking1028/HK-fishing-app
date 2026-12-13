begin;

create schema if not exists admin_center_private;
revoke all on schema admin_center_private from public, anon, authenticated;
create table if not exists admin_center_private.user_notes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  author_id uuid references auth.users(id) on delete set null,
  body text not null check (length(btrim(body)) between 1 and 1000),
  created_at timestamptz not null default now()
);
create index if not exists admin_user_notes_by_user on admin_center_private.user_notes (user_id, created_at desc);
create table if not exists admin_center_private.community_mutes (
  user_id uuid primary key references auth.users(id) on delete cascade,
  until_at timestamptz not null
);
create table if not exists admin_center_private.community_keywords (
  word text primary key check (length(word) between 2 and 60)
);
create table if not exists admin_center_private.community_highlights (
  post_id uuid primary key references public.community_posts(id) on delete cascade,
  kind text not null check (kind in ('pinned','featured')),
  created_at timestamptz not null default now()
);
create table if not exists admin_center_private.community_announcement (
  singleton boolean primary key default true check (singleton),
  body text not null check (length(btrim(body)) between 1 and 500),
  published_at timestamptz not null default now()
);
alter table admin_center_private.user_notes enable row level security;
alter table admin_center_private.community_mutes enable row level security;
alter table admin_center_private.community_keywords enable row level security;
alter table admin_center_private.community_highlights enable row level security;
alter table admin_center_private.community_announcement enable row level security;
revoke all on all tables in schema admin_center_private from public, anon, authenticated;

-- Earlier likes have no recorded timestamp. Leave them as NULL.
alter table public.community_likes add column if not exists created_at timestamptz;
alter table public.community_likes alter column created_at set default now();
create index if not exists community_likes_created_recent on public.community_likes (created_at)
  where created_at is not null;
create index if not exists community_public_posts_author on public.community_posts (user_id, created_at desc)
  where deleted_at is null and not only_me;
create index if not exists community_visible_comments_author on public.community_comments (user_id, created_at desc)
  where deleted_at is null;
create index if not exists community_visible_comments_created on public.community_comments (created_at)
  where deleted_at is null;
create index if not exists admin_content_reports_target on public.content_reports (target_user_id, created_at desc);

create or replace function public.admin_center_user(p_user uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not coalesce(public.is_admin(),false) then raise exception 'forbidden' using errcode = '42501'; end if;
  return jsonb_build_object(
    'posts', (select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc), '[]') from (
      select p.id, p.caption, p.species, p.created_at from public.community_posts p
      where p.user_id=p_user and p.deleted_at is null and not p.only_me order by p.created_at desc, p.id limit 20
    ) x),
    'comments', (select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc), '[]') from (
      select c.id, c.body, c.created_at from public.community_comments c
      where c.user_id=p_user and c.deleted_at is null and (
        exists (select 1 from public.community_posts p where p.id=c.post_id and not p.only_me and p.deleted_at is null)
        or exists (select 1 from public.community_stories s where s.id=c.story_id and s.is_published)
      ) order by c.created_at desc, c.id limit 20
    ) x),
    'reports', (select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc), '[]') from (
      select r.id, r.reason, r.status, r.created_at, 'reports' as source
        from public.content_reports r where r.target_user_id=p_user
      union all
      select r.id, r.reason, r.status, r.created_at, 'community' as source
        from public.community_reports r
        left join public.community_comments c on c.id=r.comment_id
        left join public.community_posts p on p.id=coalesce(r.post_id,c.post_id)
        where coalesce(c.user_id,p.user_id)=p_user and not coalesce(p.only_me,false)
      order by created_at desc, id limit 20
    ) x),
    'notes', (select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc), '[]') from (
      select n.body,n.created_at,coalesce(u.display_name,'管理員') as author
      from admin_center_private.user_notes n left join public.users u on u.id=n.author_id
      where n.user_id=p_user order by n.created_at desc,n.id desc limit 30
    ) x),
    'mute_until', (select until_at from admin_center_private.community_mutes where user_id=p_user and until_at>now()),
    'usage_minutes', (select round(coalesce(sum(seconds),0)/60.0,1) from public.app_usage where user_id=p_user),
    'last_usage_at', (select max(last_report_at) from public.app_usage where user_id=p_user)
  );
end;
$$;

create or replace function public.admin_center_user_rank(p_user uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not coalesce(public.is_admin(),false) then raise exception 'forbidden' using errcode = '42501'; end if;
  return jsonb_build_object(
    'quantity', (select to_jsonb(q) from public.lb_stats_rows('all','quantity',null) q where q.user_id=p_user),
    'species', (select pos from public.lb_stats_rows('all','species',null) where user_id=p_user)
  );
end;
$$;

create or replace function public.admin_center_user_note(p_user uuid, p_body text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not coalesce(public.is_admin(),false) then raise exception 'forbidden' using errcode = '42501'; end if;
  insert into admin_center_private.user_notes(user_id,author_id,body) values(p_user,auth.uid(),btrim(p_body));
  perform public.admin_log('user_note_add','user',p_user::text,'{}'::jsonb);
end;
$$;

create or replace function public.admin_center_mute(p_user uuid, p_hours int)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not coalesce(public.is_admin(),false) then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_hours is null or p_hours not in (0,1,24,168,720) then raise exception 'invalid mute duration'; end if;
  if p_hours=0 then
    delete from admin_center_private.community_mutes where user_id=p_user;
  else
    insert into admin_center_private.community_mutes(user_id,until_at)
      values(p_user,now()+make_interval(hours=>p_hours))
      on conflict(user_id) do update set until_at=excluded.until_at;
  end if;
  perform public.admin_log('community_mute','user',p_user::text,jsonb_build_object('hours',p_hours));
end;
$$;

create or replace function admin_center_private.community_text_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
declare content text;
begin
  if tg_table_name='community_posts' then
    if tg_op='UPDATE' then
      if old.caption is not distinct from new.caption and old.only_me is not distinct from new.only_me
        and old.tags is not distinct from new.tags then return new; end if;
    end if;
    if new.only_me then return new; end if;
    content := concat_ws(' ',new.caption,array_to_string(new.tags,' '));
  else
    if tg_op='UPDATE' then
      if old.body is not distinct from new.body then return new; end if;
    end if;
    content := new.body;
  end if;
  if exists(select 1 from admin_center_private.community_mutes m where m.user_id=new.user_id and m.until_at>now()) then
    raise exception 'COMMUNITY_MUTED';
  end if;
  if exists(select 1 from admin_center_private.community_keywords k where strpos(lower(content),k.word)>0) then
    raise exception 'COMMUNITY_BANNED_TEXT';
  end if;
  return new;
end;
$$;
revoke all on function admin_center_private.community_text_guard() from public, anon, authenticated;
create or replace trigger admin_center_post_text before insert or update of caption,only_me,tags on public.community_posts
  for each row execute function admin_center_private.community_text_guard();
create or replace trigger admin_center_comment_text before insert or update of body on public.community_comments
  for each row execute function admin_center_private.community_text_guard();

create or replace function public.admin_center_queue(p_kind text, p_closed boolean, p_oldest boolean, p_offset integer)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare result jsonb;
begin
  if not coalesce(public.is_admin(),false) then raise exception 'forbidden' using errcode = '42501'; end if;
  with items as (
    select 'weight' kind,c.id::text id,c.species label,'pending' status,c.created_at at
      from public.catches c where not p_closed and (p_kind in ('all','weight'))
        and c.id in (select public.lb_pending_ids())
    union all select 'species',p.catch_id::text,p.species,'pending',p.created_at
      from public.lb_species_pending() p where not p_closed and p_kind in ('all','species')
    union all select 'bulk',q.trip_id::text,q.species,'pending',q.started_at
      from public.lb_review_queue q where not p_closed and p_kind in ('all','bulk')
    union all select 'weight',a.catch_id::text,a.species,'approved',a.approved_at
      from public.lb_catch_approval a where p_closed and p_kind in ('all','weight')
    union all select 'species',coalesce(q.catch_id,q.user_id)::text,q.species,q.status,q.reviewed_at
      from public.lb_species_review q where p_closed and p_kind in ('all','species')
    union all select 'bulk',q.trip_id::text,q.species,q.status,q.reviewed_at
      from public.lb_review q where p_closed and p_kind in ('all','bulk')
    union all select 'reports',r.id::text,r.reason,r.status,case when p_closed then coalesce(r.handled_at,r.created_at) else r.created_at end
      from public.content_reports r where (r.status<>'open')=p_closed and p_kind in ('all','reports')
    union all select 'community',r.id::text,r.reason,r.status,case when p_closed then coalesce(r.handled_at,r.created_at) else r.created_at end
      from public.community_reports r
      left join public.community_comments c on c.id=r.comment_id
      left join public.community_posts p on p.id=coalesce(r.post_id,c.post_id)
      where (r.status<>'open')=p_closed and not coalesce(p.only_me,false) and p_kind in ('all','community')
    union all select 'feedback',f.id::text,f.category,f.status,case when p_closed then coalesce(f.handled_at,f.created_at) else f.created_at end
      from public.feedback f where (f.status='done')=p_closed and p_kind in ('all','feedback')
    union all select 'stories',s.id::text,s.title,case when s.is_published then 'published' else 'draft' end,
      case when s.is_published then s.published_at else s.created_at end
      from public.community_stories s where s.is_published=p_closed and p_kind in ('all','stories')
  ), page as (
    select * from items order by case when p_oldest then at end asc nulls last,
      case when not p_oldest then at end desc nulls last,kind,id,label
      offset greatest(0,least(coalesce(p_offset,0),100000)) limit 40
  )
  select jsonb_build_object('total',(select count(*) from items),'items',
    coalesce((select jsonb_agg(to_jsonb(page) order by case when p_oldest then at end asc nulls last,
      case when not p_oldest then at end desc nulls last,kind,id,label) from page),'[]')) into result;
  return result;
end;
$$;

create or replace function public.admin_center_community_stats()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare today date := (now() at time zone 'Asia/Hong_Kong')::date;
begin
  if not coalesce(public.is_admin(),false) then raise exception 'forbidden' using errcode = '42501'; end if;
  return jsonb_build_object(
    'daily', (with days as (
      select today-i as report_day,(today-i)::timestamp at time zone 'Asia/Hong_Kong' as start_at,
        (today-i+1)::timestamp at time zone 'Asia/Hong_Kong' as end_at from generate_series(0,6) i
    ) select jsonb_agg(jsonb_build_object('day',d.report_day,
      'posts',(select count(*) from public.community_posts p where p.deleted_at is null and not p.only_me and p.created_at>=d.start_at and p.created_at<d.end_at),
      'comments',(select count(*) from public.community_comments c where c.deleted_at is null and c.created_at>=d.start_at and c.created_at<d.end_at and
        (exists(select 1 from public.community_posts p where p.id=c.post_id and not p.only_me and p.deleted_at is null)
         or exists(select 1 from public.community_stories s where s.id=c.story_id and s.is_published))),
      'likes',(select count(*) from public.community_likes l where l.created_at>=d.start_at and l.created_at<d.end_at and
        (exists(select 1 from public.community_posts p where p.id=l.post_id and not p.only_me and p.deleted_at is null)
         or exists(select 1 from public.community_stories s where s.id=l.story_id and s.is_published))))
      order by d.report_day desc) from days d),
    'popular', (select coalesce(jsonb_agg(to_jsonb(x) order by x.interactions desc,x.created_at desc), '[]') from (
      select p.id,left(coalesce(nullif(p.caption,''),p.species,'動態'),120) label,p.created_at,
        (select count(*) from public.community_likes l where l.post_id=p.id)
        +(select count(*) from public.community_comments c where c.post_id=p.id and c.deleted_at is null) interactions
      from public.community_posts p where not p.only_me and p.deleted_at is null and p.created_at>=now()-interval '7 days'
      order by interactions desc,p.created_at desc,p.id limit 10
    ) x),
    'active', (select coalesce(jsonb_agg(to_jsonb(x) order by x.contributions desc,x.user_id), '[]') from (
      select a.user_id,coalesce(u.display_name,'釣友') name,count(*) contributions from (
        select p.user_id from public.community_posts p where not p.only_me and p.deleted_at is null and p.created_at>=now()-interval '7 days'
        union all select c.user_id from public.community_comments c where c.deleted_at is null and c.created_at>=now()-interval '7 days' and
          (exists(select 1 from public.community_posts p where p.id=c.post_id and not p.only_me and p.deleted_at is null)
           or exists(select 1 from public.community_stories s where s.id=c.story_id and s.is_published))
      ) a left join public.users u on u.id=a.user_id
      group by a.user_id,u.display_name order by contributions desc,a.user_id limit 10
    ) x),
    'keywords',(select coalesce(jsonb_agg(word order by word),'[]') from admin_center_private.community_keywords),
    'announcement',(select body from admin_center_private.community_announcement where singleton),
    'highlights',(select coalesce(jsonb_object_agg(h.post_id,h.kind),'{}') from admin_center_private.community_highlights h
      join public.community_posts p on p.id=h.post_id and not p.only_me and p.deleted_at is null)
  );
end;
$$;

create or replace function public.admin_center_community_set(p_action text, p_text text, p_id uuid default null)
returns void language plpgsql security definer set search_path = '' as $$
declare cleaned text := btrim(coalesce(p_text,''));
begin
  if not coalesce(public.is_admin(),false) then raise exception 'forbidden' using errcode = '42501'; end if;
  case p_action
    when 'keyword_add' then
      insert into admin_center_private.community_keywords(word) values(lower(cleaned)) on conflict do nothing;
    when 'keyword_remove' then
      delete from admin_center_private.community_keywords where word=lower(cleaned);
    when 'announcement' then
      if cleaned='' then delete from admin_center_private.community_announcement where singleton;
      else insert into admin_center_private.community_announcement(singleton,body) values(true,cleaned)
        on conflict(singleton) do update set body=excluded.body,published_at=now();
      end if;
    when 'highlight' then
      if cleaned='' then delete from admin_center_private.community_highlights where post_id=p_id;
      else
        if not exists(select 1 from public.community_posts p where p.id=p_id and not p.only_me and p.deleted_at is null)
          then raise exception 'COMMUNITY_UNAVAILABLE'; end if;
        insert into admin_center_private.community_highlights(post_id,kind) values(p_id,cleaned)
        on conflict(post_id) do update set kind=excluded.kind,created_at=now();
      end if;
    else raise exception 'unknown action';
  end case;
  perform public.admin_log('community_'||p_action,'community',p_id::text,
    case when p_action='highlight' then jsonb_build_object('kind',cleaned) else '{}'::jsonb end);
end;
$$;

-- Keep the main feed cursor unchanged. The additional panel uses existing visibility rules.
create or replace function public.community_operations()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'announcement',(select body from admin_center_private.community_announcement where singleton),
    'highlights',(select coalesce(jsonb_agg(to_jsonb(x) order by x.kind='pinned' desc,x.highlighted_at desc,x.id desc),'[]') from (
      select p.id,p.caption,p.species,p.public_area,p.created_at,p.photo_url,p.photo_paths,p.category,p.tags,p.weight_kg,
        p.length_cm,coalesce(u.display_name,'釣友') name,u.avatar,f.no founder_no,p.user_id=auth.uid() mine,
        public.community_discussion('post',p.id) discussion,h.kind,h.created_at highlighted_at
      from admin_center_private.community_highlights h join public.community_posts p on p.id=h.post_id
        left join public.users u on u.id=p.user_id left join public.founders f on f.user_id=p.user_id
      where not p.only_me and public.community_post_visible(p)
      order by h.kind='pinned' desc,h.created_at desc,p.id desc limit 3
    ) x)
  ) where auth.uid() is not null;
$$;

revoke all on function public.admin_center_user(uuid), public.admin_center_user_rank(uuid),
  public.admin_center_user_note(uuid,text), public.admin_center_mute(uuid,int),
  public.admin_center_queue(text,boolean,boolean,integer), public.admin_center_community_stats(),
  public.admin_center_community_set(text,text,uuid), public.community_operations() from public, anon, authenticated;
grant execute on function public.admin_center_user(uuid), public.admin_center_user_rank(uuid),
  public.admin_center_user_note(uuid,text), public.admin_center_mute(uuid,int),
  public.admin_center_queue(text,boolean,boolean,integer), public.admin_center_community_stats(),
  public.admin_center_community_set(text,text,uuid), public.community_operations() to authenticated;

commit;
