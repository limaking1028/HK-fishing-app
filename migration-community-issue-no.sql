begin;

alter table public.community_stories
  add column if not exists issue_no integer unique check (issue_no > 0);

-- The ALTER TABLE lock covers the backfill and trigger installation until commit.
with last_issue as (
  select coalesce(max(issue_no), 0) as n from public.community_stories
), unnumbered as (
  select id, row_number() over (order by published_at asc, id asc) as position
  from public.community_stories
  where issue_no is null and (is_published or published_at is not null)
)
update public.community_stories s set issue_no = last_issue.n + unnumbered.position
from unnumbered cross join last_issue
where s.id = unnumbered.id;

create or replace function public.community_story_assign_issue_no()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and old.issue_no is not null then
    new.issue_no := old.issue_no;
  elsif new.is_published and new.issue_no is null then
    -- Serialize first publications before reading the maximum across all stories.
    perform pg_catalog.pg_advisory_xact_lock(12050001);
    select coalesce(pg_catalog.max(s.issue_no), 0) + 1 into new.issue_no
    from public.community_stories s;
  end if;
  return new;
end;
$$;
revoke all on function public.community_story_assign_issue_no() from public, anon, authenticated;

drop trigger if exists community_story_assign_issue_no on public.community_stories;
create trigger community_story_assign_issue_no before insert or update on public.community_stories
  for each row execute function public.community_story_assign_issue_no();

-- The return type is still JSONB. Replacing the function preserves its grants.
create or replace function public.community_story_list()
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', s.id, 'title', s.title, 'category', s.category, 'cover_path', s.cover_path, 'author_nickname', s.author_nickname,
    'published_at', s.published_at, 'is_featured', s.is_featured, 'issue_no', s.issue_no
  ) order by s.is_featured desc, s.published_at desc, s.id), '[]'::jsonb)
  from public.community_stories s where auth.uid() is not null and s.is_published;
$$;

commit;
