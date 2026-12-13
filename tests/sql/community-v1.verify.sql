-- 社群 v1 驗證。只可由主人批准後喺測試庫 qyijyrcbzalvqiautvjf 套用。
-- 正式庫 lucizjohiycxdynrkjus 要另一次批准。Codex 唔准執行。
-- 用 migration 同一個管理角色執行。驗證寫入邊界及 schema，冇建立任何帖或測試帳戶。
begin;

do $$
declare
  v_table text;
  v_word text;
begin
  foreach v_table in array array['community_posts','community_stories','community_comments','community_likes','community_reports'] loop
    if not exists (
      select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relname = v_table and c.relrowsecurity
    ) then raise exception 'Missing RLS: %', v_table; end if;
    if has_table_privilege('anon', 'public.' || v_table, 'SELECT,INSERT,UPDATE,DELETE')
       or has_table_privilege('authenticated', 'public.' || v_table, 'SELECT,INSERT,UPDATE,DELETE') then
      raise exception 'Raw community table grants: %', v_table;
    end if;
  end loop;

  if not exists (
    select 1 from pg_index
    where indrelid = 'public.community_posts'::regclass and indisunique and indisvalid
      and indnkeyatts = 1 and pg_get_indexdef(indexrelid, 1, true) = 'catch_id'
      and pg_get_expr(indpred, indrelid) = '(deleted_at IS NULL)'
  ) then raise exception 'Duplicate catch publication is possible'; end if;

  if exists (
    select 1 from pg_index
    where indrelid = 'public.community_posts'::regclass and indisunique
      and indnkeyatts = 1 and pg_get_indexdef(indexrelid, 1, true) = 'catch_id' and indpred is null
  ) then raise exception 'Deleted catch publications must not prevent sharing again'; end if;

  if exists (
    select 1 from information_schema.columns where table_schema = 'public' and table_name in ('community_posts','community_stories')
      and column_name in ('latitude','longitude','spot','spot_name','coordinates')
  ) then raise exception 'Detailed location column present'; end if;

  if public.community_public_area('秘點（自訂名）', '西貢') <> '秘點'
    or public.community_public_area('自訂街名', '西貢') <> '西貢'
    or public.community_public_area('自訂街名', '22.31,114.14') <> '香港'
    or public.community_public_area('石澳', null) <> '石澳'
    or public.community_public_area(null, null) <> '香港' then
    raise exception 'Public area normalization differs from publicSpot()';
  end if;

  perform public.community_check_text(repeat('魚', 50));
  begin
    perform public.community_check_text(repeat('魚', 51));
    raise exception '51 characters accepted';
  exception when raise_exception then
    if sqlerrm <> 'COMMUNITY_TOO_LONG' then raise; end if;
  end;

  select word into v_word from public.banned_name_words limit 1;
  if v_word is not null then
    begin
      perform public.community_check_text(v_word);
      raise exception 'Banned text accepted';
    exception when raise_exception then
      if sqlerrm <> 'COMMUNITY_BANNED_TEXT' then raise; end if;
    end;
  end if;

  if exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and left(p.proname, 10) = 'community_'
      and p.proname <> 'community_cover_published'
      and has_function_privilege('anon', p.oid, 'EXECUTE')
  ) then raise exception 'Anonymous access to a community RPC'; end if;
  if not has_function_privilege('authenticated', 'public.community_feed(timestamptz,uuid)', 'EXECUTE')
     or has_function_privilege('authenticated', 'public.community_check_text(text)', 'EXECUTE') then
    raise exception 'Unexpected community RPC grants';
  end if;
  if not exists (select 1 from storage.buckets where id = 'community-story-covers' and not public) then
    raise exception 'Missing private story covers bucket';
  end if;
end $$;

-- 清除執行者 JWT 聲明，驗證 RPC 各自嘅登入／管理員保護。
select set_config('request.jwt.claim.sub', '', true);
select set_config('request.jwt.claims', '{}', true);
do $$
begin
  if public.community_feed() <> '[]'::jsonb or public.community_story_list() <> '[]'::jsonb then
    raise exception 'Anonymous community data';
  end if;
  begin
    perform public.community_admin_page();
    raise exception 'Admin page accepted a guest caller';
  exception when raise_exception then
    if sqlerrm <> 'COMMUNITY_UNAVAILABLE' then raise; end if;
  end;
  begin
    perform public.community_publish(gen_random_uuid(), null);
    raise exception 'A guest published a catch';
  exception when raise_exception then
    if sqlerrm <> 'COMMUNITY_UNAVAILABLE' then raise; end if;
  end;
end $$;

rollback;
