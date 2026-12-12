-- 釣港：驗證漁具店／船家名錄 v1（只讀，冇種資料）
-- 只可由主人批准後喺測試庫 qyijyrcbzalvqiautvjf 執行。
-- 正式庫 lucizjohiycxdynrkjus 未獲另一次批准前唔准套用。Codex 唔准執行。
-- 請喺套用 migration 後，用測試庫 SQL Editor 執行整份檔案。

begin read only;

select set_config('merchants_verify.active_count',
  (select count(*)::text from public.merchants where is_active), true);
select set_config('merchants_verify.row_count',
  (select count(*)::text from public.merchants), true);

do $$
begin
  if not (select relrowsecurity from pg_class where oid = 'public.merchants'::regclass) then
    raise exception 'merchants RLS must be enabled';
  end if;
  if not has_table_privilege('anon', 'public.merchants', 'select')
    or not has_table_privilege('authenticated', 'public.merchants', 'select')
    or has_table_privilege('anon', 'public.merchants', 'insert, update, delete')
    or not has_table_privilege('authenticated', 'public.merchants', 'insert')
    or not has_table_privilege('authenticated', 'public.merchants', 'update')
    or not has_table_privilege('authenticated', 'public.merchants', 'delete') then
    raise exception 'unexpected merchants grants';
  end if;
  if (select count(*) from pg_policies
      where schemaname = 'public' and tablename = 'merchants') <> 5
    or not exists (
      select from pg_policies
       where schemaname = 'public' and tablename = 'merchants'
         and cmd = 'SELECT' and roles @> array['anon', 'authenticated']::name[]
         and qual in ('is_active', '(is_active)')
    )
    or (select count(distinct cmd) from pg_policies
      where schemaname = 'public' and tablename = 'merchants'
        and roles = array['authenticated']::name[]
        and ((cmd in ('SELECT', 'UPDATE', 'DELETE') and qual ilike '%is_admin()%')
          or cmd = 'INSERT')
        and ((cmd in ('INSERT', 'UPDATE') and with_check ilike '%is_admin()%')
          or cmd in ('SELECT', 'DELETE'))) <> 4 then
    raise exception 'unexpected merchants read or write policies';
  end if;
  if not exists (
    select from storage.buckets where id = 'merchant-photos' and public
      and file_size_limit = 5242880
      and allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp']
  ) or not exists (
    select from pg_policies where schemaname = 'storage' and tablename = 'objects'
      and policyname = 'merchants_admin_photos' and cmd = 'ALL'
      and roles = array['authenticated']::name[]
      and qual ilike '%merchant-photos%' and qual ilike '%is_admin()%'
      and with_check ilike '%merchant-photos%' and with_check ilike '%is_admin()%'
  ) then
    raise exception 'unexpected merchant photo bucket or storage policy';
  end if;
end;
$$;

set local role anon;
do $$
begin
  if exists (select 1 from public.merchants where not is_active)
    or (select count(*) from public.merchants) <> current_setting('merchants_verify.active_count')::bigint then
    raise exception 'anon must see exactly the active merchants';
  end if;
end;
$$;
reset role;

select set_config('request.jwt.claims', '{}', true);
select set_config('request.jwt.claim.sub', '', true);
set local role authenticated;
do $$
begin
  if public.is_admin() or exists (select 1 from public.merchants where not is_active)
    or (select count(*) from public.merchants) <> current_setting('merchants_verify.active_count')::bigint then
    raise exception 'regular authenticated users must see exactly the active merchants';
  end if;
end;
$$;
reset role;

select set_config('request.jwt.claims',
  coalesce((select jsonb_build_object('sub', user_id)::text from public.admins limit 1), '{}'), true);
select set_config('request.jwt.claim.sub', coalesce(current_setting('request.jwt.claims')::jsonb ->> 'sub', ''), true);
set local role authenticated;
do $$
begin
  if current_setting('request.jwt.claim.sub') <> '' and
    (not public.is_admin()
      or (select count(*) from public.merchants) <> current_setting('merchants_verify.row_count')::bigint) then
    raise exception 'admins must see active and inactive merchants';
  end if;
end;
$$;
reset role;

rollback;
