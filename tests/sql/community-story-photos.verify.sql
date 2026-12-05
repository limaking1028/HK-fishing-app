-- Read-only verification for the TEST migration owner. The default expects the migration.
-- To verify a rollback instead, set hkf.verify_story_photos = 'rollback' in the session.
begin read only;

do $$
declare
  stories regclass := 'public.community_stories'::regclass;
  save_rpc regprocedure := 'public.community_admin_story_save(jsonb,uuid)'::regprocedure;
  published regprocedure := 'public.community_cover_published(text)'::regprocedure;
  list_rpc regprocedure := to_regprocedure('public.community_admin_story_list()');
  validator regprocedure := to_regprocedure('public.community_story_photos_valid(jsonb)');
  rpc regprocedure;
  sample jsonb;
  six jsonb;
begin
  if current_setting('hkf.verify_story_photos', true) = 'rollback' then
    if list_rpc is not null or validator is not null
        or exists (select from pg_attribute where attrelid = stories and attname = 'photos' and not attisdropped)
        or pg_get_functiondef(save_rpc) like '%v_story.photos%'
        or pg_get_functiondef(published) like '%s.photos%' then
      raise exception 'Inline photo schema or RPC references remain after rollback';
    end if;
    return;
  end if;

  if not exists (select from pg_attribute a join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
      where a.attrelid = stories and a.attname = 'photos' and a.atttypid = 'jsonb'::regtype
      and a.attnotnull and not a.attisdropped and pg_get_expr(d.adbin, d.adrelid) = '''[]''::jsonb')
    or not exists (select from pg_constraint where conrelid = stories and convalidated and contype = 'c'
      and conname = 'community_stories_photos_valid' and pg_get_constraintdef(oid) like '%community_story_photos_valid(photos)%') then
    raise exception 'Missing photos column, default or validated constraint';
  end if;

  select jsonb_agg(jsonb_build_object('path', i || '.jpg', 'caption', repeat('魚', 200)))
    into six from generate_series(1,6) i;
  if not public.community_story_photos_valid('[]') or not public.community_story_photos_valid(six)
    or not public.community_story_photos_valid('[{"path":"nested/one.jpg"}]') then
    raise exception 'Valid photo array rejected';
  end if;
  foreach sample in array array['null'::jsonb, '{}', '[null]', '[{}]', '[{"path":3}]',
      '[{"path":""}]', '[{"path":" a.jpg"}]', '[{"path":"a.jpg "}]', '[{"path":"a/../b"}]',
      '[{"path":"https://other.invalid/a"}]', '[{"path":"a","caption":null}]', '[{"path":"a","extra":1}]',
      jsonb_build_array(jsonb_build_object('path', 'a' || chr(127))),
      jsonb_build_array(jsonb_build_object('path', 'a', 'caption', repeat('魚', 201))), six || six] loop
    if public.community_story_photos_valid(sample) is distinct from false then
      raise exception 'Invalid photo array accepted: %', sample;
    end if;
  end loop;

  if validator is null or list_rpc is null or has_function_privilege('anon', validator, 'execute')
      or has_function_privilege('authenticated', validator, 'execute') then
    raise exception 'Missing functions or unexpected photo validator grants';
  end if;
  foreach rpc in array array[list_rpc, save_rpc] loop
    if has_function_privilege('anon', rpc, 'execute') or not has_function_privilege('authenticated', rpc, 'execute')
        or not (select prosecdef from pg_proc where oid = rpc)
        or pg_get_functiondef(rpc) not like '%if auth.uid() is null or not public.is_admin() then raise%' then
      raise exception 'Unexpected admin RPC grants or guard: %', rpc;
    end if;
  end loop;

  if not exists (select from pg_policies where schemaname = 'storage' and tablename = 'objects'
      and policyname = 'community_covers_admin_upload' and cmd = 'INSERT' and roles = array['authenticated']::name[]
      and with_check like '%community-story-covers%is_admin()%')
    or not exists (select from pg_policies where schemaname = 'storage' and tablename = 'objects'
      and policyname = 'community_covers_admin_delete' and cmd = 'DELETE' and roles = array['authenticated']::name[]
      and qual like '%community-story-covers%is_admin()%community_cover_published(name)%') then
    raise exception 'Unexpected story storage write policies';
  end if;
  if pg_get_functiondef(published) not like '%s.is_published%cover_path = p_path%s.photos @>%'
    or exists (select from (
        select cover_path as path, is_published from public.community_stories
        union all
        select photo->>'path', s.is_published from public.community_stories s, jsonb_array_elements(s.photos) photo
      ) refs where path is not null group by path
      having public.community_cover_published(path) is distinct from bool_or(is_published)) then
    raise exception 'Published storage predicate differs from published covers and inline photos';
  end if;
end;
$$;

rollback;
