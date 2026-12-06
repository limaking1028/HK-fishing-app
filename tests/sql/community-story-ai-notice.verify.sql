-- Read-only verification for the TEST migration owner. The default expects the migration.
-- To verify a rollback instead, set hkf.verify_story_ai_notice = 'rollback' in the session.
begin read only;

do $$
declare
  stories regclass := 'public.community_stories'::regclass;
  save_rpc regprocedure := 'public.community_admin_story_save(jsonb,uuid)'::regprocedure;
  list_rpc regprocedure := 'public.community_admin_story_list()'::regprocedure;
  reader_rpc regprocedure := 'public.community_story(uuid)'::regprocedure;
  rpc regprocedure;
  con_def text;
  save_def text;
  sample public.community_stories;
begin
  save_def := pg_get_functiondef(save_rpc);

  if current_setting('hkf.verify_story_ai_notice', true) = 'rollback' then
    if exists (select from pg_attribute where attrelid = stories and attname = 'ai_image_notice' and not attisdropped)
        or exists (select from pg_constraint where conrelid = stories and conname = 'community_stories_ai_image_notice_valid')
        or save_def like '%ai_image_notice%'
        or save_def not like '%v_story.photos%' then
      raise exception 'AI image notice schema or RPC references remain (or photos missing) after rollback';
    end if;
    return;
  end if;

  if not exists (
    select from pg_attribute a
    where a.attrelid = stories and a.attname = 'ai_image_notice'
      and a.atttypid = 'text'::regtype and not a.attnotnull and not a.attisdropped
  ) then
    raise exception 'Missing nullable text column ai_image_notice on public.community_stories';
  end if;

  select pg_get_constraintdef(oid) into con_def
  from pg_constraint
  where conrelid = stories and convalidated and contype = 'c'
    and conname = 'community_stories_ai_image_notice_valid';
  if con_def is null or con_def not like '%ai_image_notice%'
      or con_def not like '%partial%' or con_def not like '%full%' then
    raise exception 'Missing or invalid validated CHECK constraint community_stories_ai_image_notice_valid';
  end if;

  sample.id := null;
  if not coalesce(to_jsonb(sample) ? 'ai_image_notice', false) then
    raise exception 'Row type serialization to_jsonb(community_stories) does not include ai_image_notice';
  end if;

  foreach rpc in array array[save_rpc, list_rpc, reader_rpc] loop
    if has_function_privilege('anon', rpc, 'execute')
        or not has_function_privilege('authenticated', rpc, 'execute')
        or not (select prosecdef from pg_proc where oid = rpc) then
      raise exception 'Unexpected RPC grants or security definer setting: %', rpc;
    end if;
  end loop;

  foreach rpc in array array[save_rpc, list_rpc] loop
    if pg_get_functiondef(rpc) not like '%if auth.uid() is null or not public.is_admin() then raise%' then
      raise exception 'Missing admin guard on RPC: %', rpc;
    end if;
  end loop;

  if save_def not like '%v_story.ai_image_notice%'
      or save_def not like '%COMMUNITY_BAD_AI_NOTICE%'
      or save_def not like '%excluded.ai_image_notice%'
      or save_def not like '%v_story.photos%'
      or save_def not like '%community_story_photos_valid%' then
    raise exception 'community_admin_story_save missing ai_image_notice validation/storage or lost photos handling';
  end if;

  if save_def not like '%select * into v_story from public.community_stories where id = p_id for update;%'
      or save_def !~ $re$if p_story \? 'ai_image_notice' then\s+if jsonb_typeof\(p_story->'ai_image_notice'\) not in \('null', 'string'\) then\s+raise exception 'COMMUNITY_BAD_AI_NOTICE';\s+end if;\s+v_story\.ai_image_notice := nullif\(btrim\(p_story->>'ai_image_notice'\), ''\);\s+if v_story\.ai_image_notice is not null and v_story\.ai_image_notice not in \('partial', 'full'\) then\s+raise exception 'COMMUNITY_BAD_AI_NOTICE';\s+end if;\s+end if;$re$
      or array_length(regexp_split_to_array(save_def, $re$v_story\.ai_image_notice\s*:=$re$), 1) <> 2 then
    raise exception 'community_admin_story_save must only validate/assign ai_image_notice when key is present so absent keys keep existing value';
  end if;

  if pg_get_functiondef(list_rpc) not like '%to_jsonb(s)%'
      or pg_get_functiondef(reader_rpc) not like '%to_jsonb(s)%' then
    raise exception 'Story list or reader RPC no longer serializes full row via to_jsonb(s)';
  end if;

  if exists (
    select 1 from public.community_stories
    where ai_image_notice is not null and ai_image_notice not in ('partial', 'full')
  ) then
    raise exception 'Existing row violates ai_image_notice allowed values';
  end if;
end;
$$;

rollback;
