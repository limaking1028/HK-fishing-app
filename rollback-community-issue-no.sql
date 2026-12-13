-- Rolling back discards the assigned issue numbers.
begin;

create or replace function public.community_story_list()
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', s.id, 'title', s.title, 'category', s.category, 'cover_path', s.cover_path, 'author_nickname', s.author_nickname,
    'published_at', s.published_at, 'is_featured', s.is_featured
  ) order by s.is_featured desc, s.published_at desc, s.id), '[]'::jsonb)
  from public.community_stories s where auth.uid() is not null and s.is_published;
$$;

drop trigger if exists community_story_assign_issue_no on public.community_stories;
drop function if exists public.community_story_assign_issue_no();
alter table public.community_stories drop column if exists issue_no;

commit;
