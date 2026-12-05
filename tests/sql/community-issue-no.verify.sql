-- Run as the migration owner after applying migration-community-issue-no.sql.
begin read only;

do $$
declare
  stories regclass := 'public.community_stories'::regclass;
  issue_column smallint;
begin
  select attnum into issue_column from pg_attribute
  where attrelid = stories and attname = 'issue_no' and not attisdropped
    and atttypid = 'integer'::regtype and not attnotnull;
  if issue_column is null then raise exception 'Expected nullable integer issue_no'; end if;

  if not exists (select from pg_constraint where conrelid = stories and contype = 'u'
      and conkey = array[issue_column] and convalidated)
    or not exists (select from pg_constraint where conrelid = stories and contype = 'c'
      and pg_get_expr(conbin, conrelid) = '(issue_no > 0)' and convalidated) then
    raise exception 'Missing issue number constraints';
  end if;

  if exists (select from public.community_stories
      where (is_published or published_at is not null) and issue_no is null) then
    raise exception 'Previously published story has no issue number';
  end if;

  if not exists (select from pg_trigger where tgrelid = stories
      and tgfoid = 'public.community_story_assign_issue_no()'::regprocedure
      and tgtype = 23 -- BEFORE ROW, INSERT and UPDATE
      and tgenabled in ('O', 'A')) then
    raise exception 'Missing issue number trigger';
  end if;

  if has_function_privilege('anon', 'public.community_story_assign_issue_no()', 'execute')
    or has_function_privilege('authenticated', 'public.community_story_assign_issue_no()', 'execute')
    or has_function_privilege('anon', 'public.community_story_list()', 'execute')
    or not has_function_privilege('authenticated', 'public.community_story_list()', 'execute') then
    raise exception 'Unexpected story function grants';
  end if;
end;
$$;

-- Exercise the signed-in list with a transaction-local subject, including its display order.
set local "request.jwt.claim.sub" = '00000000-0000-0000-0000-000000000001';
do $$
begin
  if jsonb_path_query_array(public.community_story_list(), '$[*].issue_no') is distinct from (
    select coalesce(jsonb_agg(s.issue_no order by s.is_featured desc, s.published_at desc, s.id), '[]'::jsonb)
    from public.community_stories s where s.is_published
  ) then raise exception 'Story list issue numbers differ from published stories'; end if;
end;
$$;

rollback;
