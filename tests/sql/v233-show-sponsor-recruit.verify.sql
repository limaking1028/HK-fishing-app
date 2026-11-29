-- 只喺測試庫 qyijyrcbzalvqiautvjf 跑。全部 fixture 會 rollback。
-- 驗證：預設 true；anon 只可以讀 boolean；非管理員唔可以寫；管理員開關會改公開讀值並寫 audit；
-- 列缺失或類型唔對時公開讀回退 true；get_leaderboard_sponsor 行為不變。

begin;

insert into auth.users (id, email)
values ('23300000-0000-4000-8000-000000000001', 'v233-recruit-user@example.invalid'),
       ('23300000-0000-4000-8000-000000000003', 'v233-recruit-admin@example.invalid');
insert into public.users (id, email, display_name)
values ('23300000-0000-4000-8000-000000000001', 'v233-recruit-user@example.invalid', 'v233 recruit user'),
       ('23300000-0000-4000-8000-000000000003', 'v233-recruit-admin@example.invalid', 'v233 recruit admin')
on conflict (id) do update set display_name = excluded.display_name;
insert into public.admins (user_id) values ('23300000-0000-4000-8000-000000000003');

-- 測試庫可能未有 admin_audit／admin_log。喺呢個 transaction 補一個暫時版本，rollback 會清走。
do $setup$
begin
  if to_regclass('public.admin_audit') is null then
    execute $c$
      create table public.admin_audit (
        id          bigserial primary key,
        admin_id    uuid,
        admin_email text,
        action      text not null,
        target_type text,
        target_id   text,
        detail      jsonb not null default '{}'::jsonb,
        created_at  timestamptz not null default now()
      );
      alter table public.admin_audit enable row level security;
      revoke all on public.admin_audit from anon, authenticated;
    $c$;
  end if;
  if to_regprocedure('public.admin_log(text, text, text, jsonb)') is null then
    execute $c$
      create function public.admin_log(p_action text, p_type text, p_target text, p_detail jsonb)
      returns void
      language sql
      security definer
      set search_path = public, auth
      as $$
        insert into public.admin_audit (admin_id, admin_email, action, target_type, target_id, detail)
        values (
          auth.uid(),
          (select email from auth.users where id = auth.uid()),
          p_action, p_type, p_target, coalesce(p_detail, '{}'::jsonb)
        );
      $$;
      revoke all on function public.admin_log(text, text, text, jsonb) from public, anon, authenticated;
    $c$;
  end if;
end
$setup$;

create temporary table v233_sponsor_snapshot as
  select public.get_leaderboard_sponsor() as sponsor;

do $$
begin
  if not exists (
    select 1 from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'get_show_sponsor_recruit'
      and pg_get_function_identity_arguments(p.oid) = ''
      and pg_get_function_result(p.oid) = 'boolean'
  ) then
    raise exception 'get_show_sponsor_recruit must return boolean and take no args';
  end if;
  if not exists (
    select 1 from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'admin_set_show_sponsor_recruit'
      and pg_get_function_identity_arguments(p.oid) = 'p_show boolean'
      and pg_get_function_result(p.oid) = 'boolean'
  ) then
    raise exception 'admin_set_show_sponsor_recruit signature mismatch';
  end if;

  if not has_function_privilege('anon', 'public.get_show_sponsor_recruit()', 'execute') then
    raise exception 'anon must be able to execute get_show_sponsor_recruit';
  end if;
  if not has_function_privilege('authenticated', 'public.get_show_sponsor_recruit()', 'execute') then
    raise exception 'authenticated must be able to execute get_show_sponsor_recruit';
  end if;
  if has_function_privilege('anon', 'public.admin_set_show_sponsor_recruit(boolean)', 'execute') then
    raise exception 'anon must not execute admin_set_show_sponsor_recruit';
  end if;
  if not has_function_privilege('authenticated', 'public.admin_set_show_sponsor_recruit(boolean)', 'execute') then
    raise exception 'authenticated must be able to execute admin_set_show_sponsor_recruit';
  end if;

  if public.get_show_sponsor_recruit() is not true then
    raise exception 'Default get_show_sponsor_recruit must be true, got %', public.get_show_sponsor_recruit();
  end if;
end;
$$;

-- anon 可以讀，唔可以寫
set local role anon;
select set_config('request.jwt.claims', '', true);
do $$
declare err text;
begin
  if public.get_show_sponsor_recruit() is not true then
    raise exception 'anon default read must be true';
  end if;
  begin
    perform public.admin_set_show_sponsor_recruit(false);
    raise exception 'anon must not be able to call admin_set_show_sponsor_recruit';
  exception
    when others then
      get stacked diagnostics err = message_text;
      if err = 'anon must not be able to call admin_set_show_sponsor_recruit' then
        raise;
      end if;
  end;
end;
$$;
reset role;

-- 普通登入者唔可以寫
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"23300000-0000-4000-8000-000000000001","role":"authenticated"}', true);
do $$
declare err text;
begin
  begin
    perform public.admin_set_show_sponsor_recruit(false);
    raise exception 'non-admin must be forbidden';
  exception
    when others then
      get stacked diagnostics err = message_text;
      if err not ilike '%forbidden%' then
        raise exception 'non-admin expected forbidden, got %', err;
      end if;
  end;
  if public.get_show_sponsor_recruit() is not true then
    raise exception 'non-admin must not change the flag';
  end if;
end;
$$;
reset role;

-- 管理員關
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"23300000-0000-4000-8000-000000000003","role":"authenticated"}', true);
do $$
begin
  if public.admin_set_show_sponsor_recruit(false) is not false then
    raise exception 'admin set false should return false';
  end if;
end;
$$;
reset role;

set local role anon;
select set_config('request.jwt.claims', '', true);
do $$
begin
  if public.get_show_sponsor_recruit() is not false then
    raise exception 'anon must read false after admin turned it off';
  end if;
end;
$$;
reset role;

do $$
begin
  if not exists (
    select 1 from public.admin_audit
     where admin_id = '23300000-0000-4000-8000-000000000003'
       and action = 'sponsor_recruit_off'
       and target_type = 'config'
       and target_id = 'show_sponsor_recruit'
       and detail->>'show' = 'false'
  ) then
    raise exception 'missing sponsor_recruit_off audit row';
  end if;
end;
$$;

-- 管理員開
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"23300000-0000-4000-8000-000000000003","role":"authenticated"}', true);
do $$
declare err text;
begin
  if public.admin_set_show_sponsor_recruit(true) is not true then
    raise exception 'admin set true should return true';
  end if;
  begin
    perform public.admin_set_show_sponsor_recruit(null);
    raise exception 'null p_show must be rejected';
  exception
    when others then
      get stacked diagnostics err = message_text;
      if err not ilike '%show_required%' then
        raise exception 'null p_show expected show_required, got %', err;
      end if;
  end;
end;
$$;
reset role;

set local role anon;
select set_config('request.jwt.claims', '', true);
do $$
begin
  if public.get_show_sponsor_recruit() is not true then
    raise exception 'anon must read true after admin turned it on';
  end if;
end;
$$;
reset role;

do $$
declare
  sponsor_after jsonb := public.get_leaderboard_sponsor();
begin
  if not exists (
    select 1 from public.admin_audit
     where admin_id = '23300000-0000-4000-8000-000000000003'
       and action = 'sponsor_recruit_on'
       and target_type = 'config'
       and target_id = 'show_sponsor_recruit'
       and detail->>'show' = 'true'
  ) then
    raise exception 'missing sponsor_recruit_on audit row';
  end if;

  -- 回退：刪走鍵、或寫入非 boolean，公開讀都要當 true
  delete from public.app_config where key = 'show_sponsor_recruit';
  if public.get_show_sponsor_recruit() is not true then
    raise exception 'missing key must fall back to true';
  end if;
  insert into public.app_config (key, value)
  values ('show_sponsor_recruit', '{"enabled":false}'::jsonb);
  if public.get_show_sponsor_recruit() is not true then
    raise exception 'non-boolean value must fall back to true';
  end if;
  update public.app_config
     set value = 'true'::jsonb
   where key = 'show_sponsor_recruit';

  if sponsor_after is distinct from (select sponsor from v233_sponsor_snapshot) then
    raise exception 'get_leaderboard_sponsor changed: before=% after=%',
      (select sponsor from v233_sponsor_snapshot), sponsor_after;
  end if;
  if sponsor_after is not null and exists (
    select 1
      from jsonb_object_keys(sponsor_after) as k(key)
     where k.key not in ('shop_name', 'address', 'prize', 'link_url', 'prize_image_url')
  ) then
    raise exception 'get_leaderboard_sponsor grew unexpected keys: %', sponsor_after;
  end if;
end;
$$;

rollback;
