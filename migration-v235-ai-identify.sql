-- ============================================================
-- 釣港 V1.8：記錄魚獲內嵌 AI 自動認魚（Beta）資料庫升級
-- 只可由主人批准後先於測試庫（qyijyrcbzalvqiautvjf）執行驗證，
-- 驗證無誤後再於正式庫（lucizjohiycxdynrkjus）套用。
--
-- 可重複執行（idempotent）。回滾請執行 rollback-v235-ai-identify.sql。
-- 依賴：public.is_admin()、public.admins、public.ai_training_consent（可選存在）。
-- ============================================================

begin;

-- 1. 全站 AI 認魚系統設定與安全熔斷（單行表，後台即時修改唔使重發 App）
create table if not exists public.ai_identify_settings (
  id integer primary key default 1 check (id = 1),
  enabled boolean not null default true,
  daily_user_limit integer not null default 5 check (daily_user_limit between 1 and 50),
  bonus_unlock_amount integer not null default 2 check (bonus_unlock_amount between 0 and 10),
  global_daily_limit integer not null default 250 check (global_daily_limit between 10 and 50000),
  model_name text not null default 'gemini-3.5-flash-lite'
    check (model_name in ('gemini-3.5-flash-lite', 'gemini-helium', 'gemini-3.1-flash-lite')),
  updated_at timestamptz not null default now()
);

insert into public.ai_identify_settings (id)
values (1)
on conflict (id) do nothing;

alter table public.ai_identify_settings enable row level security;
revoke all on table public.ai_identify_settings from public, anon, authenticated;

-- 2. 用戶當日合規解鎖加碼（每人每日限領 1 次：瀏覽商戶精選 5 秒 或 首頁貢獻 1 張舊魚相）
create table if not exists public.ai_identify_daily_bonus (
  user_id uuid not null references auth.users(id) on delete cascade,
  day date not null,
  bonus_type text not null check (bonus_type in ('merchant_browse', 'sample_upload')),
  bonus_amount integer not null default 2 check (bonus_amount between 1 and 10),
  created_at timestamptz not null default now(),
  primary key (user_id, day)
);

create index if not exists ai_identify_daily_bonus_day_idx
  on public.ai_identify_daily_bonus (day desc);

alter table public.ai_identify_daily_bonus enable row level security;
revoke all on table public.ai_identify_daily_bonus from public, anon, authenticated;

-- 3. AI 實時認魚紀錄與每日計數（不存圖片原檔，保護私隱）
create table if not exists public.ai_identify_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  day date not null,
  is_admin_call boolean not null default false,
  status text not null default 'pending' check (status in ('pending', 'ok', 'error')),
  is_fish_photo boolean,
  multiple_fish boolean not null default false,
  top_species text,
  in_catalog boolean,
  confidence text check (confidence is null or confidence in ('high', 'medium', 'low')),
  hazard_level text not null default 'none' check (hazard_level in ('none', 'food', 'toxic')),
  candidates jsonb not null default '[]'::jsonb,
  final_species text,
  user_corrected boolean,
  catch_id uuid,
  model_used text,
  latency_ms integer check (latency_ms is null or latency_ms >= 0),
  error_code text,
  created_at timestamptz not null default now()
);

create index if not exists ai_identify_logs_user_day_idx
  on public.ai_identify_logs (user_id, day)
  where status in ('pending', 'ok');

create index if not exists ai_identify_logs_day_idx
  on public.ai_identify_logs (day desc, is_admin_call)
  where status in ('pending', 'ok');

create index if not exists ai_identify_logs_created_idx
  on public.ai_identify_logs (created_at desc);

alter table public.ai_identify_logs enable row level security;
revoke all on table public.ai_identify_logs from public, anon, authenticated;

-- 4. 擴展現有 ai_fish_samples（若已建立）：區分「首頁舊相」vs「行程自動收集」
do $$
begin
  if to_regclass('public.ai_fish_samples') is not null then
    alter table public.ai_fish_samples
      add column if not exists source text not null default 'home_upload',
      add column if not exists catch_id uuid,
      add column if not exists ai_predicted_species text;

    if not exists (
      select 1 from pg_constraint
      where conname = 'ai_fish_samples_source_check'
        and conrelid = 'public.ai_fish_samples'::regclass
    ) then
      alter table public.ai_fish_samples
        add constraint ai_fish_samples_source_check
        check (source in ('home_upload', 'trip_auto'));
    end if;

    create index if not exists ai_fish_samples_source_idx
      on public.ai_fish_samples (source, created_at desc);
  end if;
end;
$$;

-- 5. 用戶查詢今日 AI 認魚配額狀態
create or replace function public.ai_identify_quota_status()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_day date := (now() at time zone 'Asia/Hong_Kong')::date;
  v_is_admin boolean := false;
  v_cfg record;
  v_used integer := 0;
  v_global_used integer := 0;
  v_bonus integer := 0;
  v_bonus_type text := null;
  v_total_limit integer := 5;
begin
  if v_uid is null then
    raise exception 'AUTH_REQUIRED' using errcode = '42501';
  end if;

  select exists (select 1 from public.admins where user_id = v_uid) into v_is_admin;

  select enabled, daily_user_limit, bonus_unlock_amount, global_daily_limit, model_name
  into v_cfg
  from public.ai_identify_settings
  where id = 1;

  if not found then
    v_cfg := row(true, 5, 2, 250, 'gemini-3.5-flash-lite');
  end if;

  select count(*)::integer into v_used
  from public.ai_identify_logs
  where user_id = v_uid
    and day = v_day
    and status in ('pending', 'ok');

  select count(*)::integer into v_global_used
  from public.ai_identify_logs
  where day = v_day
    and is_admin_call = false
    and status in ('pending', 'ok');

  select b.bonus_amount, b.bonus_type
  into v_bonus, v_bonus_type
  from public.ai_identify_daily_bonus b
  where b.user_id = v_uid and b.day = v_day;

  v_bonus := coalesce(v_bonus, 0);
  v_total_limit := v_cfg.daily_user_limit + v_bonus;

  return jsonb_build_object(
    'day', to_char(v_day, 'YYYY-MM-DD'),
    'enabled', v_cfg.enabled,
    'is_admin', v_is_admin,
    'daily_limit', v_cfg.daily_user_limit,
    'bonus_unlock_amount', v_cfg.bonus_unlock_amount,
    'bonus_claimed', (v_bonus > 0),
    'bonus_amount', v_bonus,
    'bonus_type', v_bonus_type,
    'used_today', v_used,
    'total_limit', v_total_limit,
    'remaining', case when v_is_admin then 999 else greatest(0, v_total_limit - v_used) end,
    'global_used_today', v_global_used,
    'global_limit', v_cfg.global_daily_limit,
    'global_exhausted', (not v_is_admin and v_global_used >= v_cfg.global_daily_limit)
  );
end;
$$;

revoke all on function public.ai_identify_quota_status() from public, anon, authenticated;
grant execute on function public.ai_identify_quota_status() to authenticated;

-- 6. 用戶領取每日 +2 合規加碼（瀏覽商戶精選 5 秒 或 首頁貢獻 1 張舊魚相；每日限領 1 次）
create or replace function public.ai_identify_claim_bonus(p_type text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_day date := (now() at time zone 'Asia/Hong_Kong')::date;
  v_type text := lower(btrim(coalesce(p_type, '')));
  v_bonus_amt integer := 2;
  v_has_upload boolean := false;
  v_inserted integer := 0;
begin
  if v_uid is null then
    raise exception 'AUTH_REQUIRED' using errcode = '42501';
  end if;

  if v_type not in ('merchant_browse', 'sample_upload') then
    raise exception 'AI_BONUS_INVALID_TYPE' using errcode = '22023';
  end if;

  select bonus_unlock_amount into v_bonus_amt
  from public.ai_identify_settings where id = 1;
  v_bonus_amt := coalesce(v_bonus_amt, 2);

  if v_bonus_amt <= 0 then
    return jsonb_build_object(
      'claimed', false,
      'already_claimed', false,
      'bonus_amount', 0,
      'quota', public.ai_identify_quota_status()
    );
  end if;

  if v_type = 'sample_upload' and to_regclass('public.ai_fish_samples') is not null then
    execute $q$
      select exists (
        select 1 from public.ai_fish_samples
        where user_id = $1
          and status <> 'rejected'
          and (created_at at time zone 'Asia/Hong_Kong')::date = $2
      )
    $q$ into v_has_upload using v_uid, v_day;

    if not coalesce(v_has_upload, false) then
      raise exception 'AI_BONUS_NO_SAMPLE_TODAY' using errcode = 'P0001';
    end if;
  end if;

  insert into public.ai_identify_daily_bonus (user_id, day, bonus_type, bonus_amount)
  values (v_uid, v_day, v_type, v_bonus_amt)
  on conflict (user_id, day) do nothing;

  get diagnostics v_inserted = row_count;

  return jsonb_build_object(
    'claimed', (v_inserted > 0),
    'already_claimed', (v_inserted = 0),
    'bonus_amount', case when v_inserted > 0 then v_bonus_amt else 0 end,
    'quota', public.ai_identify_quota_status()
  );
end;
$$;

revoke all on function public.ai_identify_claim_bonus(text) from public, anon, authenticated;
grant execute on function public.ai_identify_claim_bonus(text) to authenticated;

-- 7. 伺服器端原子扣額度（僅限 Edge Function service_role 呼叫）
create or replace function public.ai_identify_consume_quota(p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_day date := (now() at time zone 'Asia/Hong_Kong')::date;
  v_is_admin boolean := false;
  v_is_banned boolean := false;
  v_cfg record;
  v_used integer := 0;
  v_global_used integer := 0;
  v_bonus integer := 0;
  v_total_limit integer := 5;
  v_log_id uuid;
begin
  if p_user_id is null then
    return jsonb_build_object('ok', false, 'error_code', 'AUTH_REQUIRED');
  end if;

  -- 同日原子鎖，防止並發請求繞過個人額度或全站安全熔斷
  perform pg_advisory_xact_lock(hashtext('ai_identify_quota:' || v_day::text));

  select exists (select 1 from public.admins where user_id = p_user_id) into v_is_admin;
  select exists (
    select 1 from auth.users a
    where a.id = p_user_id and a.banned_until is not null and a.banned_until > now()
  ) into v_is_banned;

  if v_is_banned then
    return jsonb_build_object('ok', false, 'error_code', 'USER_BANNED');
  end if;

  select enabled, daily_user_limit, bonus_unlock_amount, global_daily_limit, model_name
  into v_cfg
  from public.ai_identify_settings
  where id = 1;

  if not found then
    v_cfg := row(true, 5, 2, 250, 'gemini-3.5-flash-lite');
  end if;

  if not v_cfg.enabled and not v_is_admin then
    return jsonb_build_object('ok', false, 'error_code', 'AI_DISABLED');
  end if;

  select count(*)::integer into v_global_used
  from public.ai_identify_logs
  where day = v_day
    and is_admin_call = false
    and status in ('pending', 'ok');

  if not v_is_admin and v_global_used >= v_cfg.global_daily_limit then
    return jsonb_build_object(
      'ok', false,
      'error_code', 'AI_GLOBAL_LIMIT',
      'global_used_today', v_global_used,
      'global_limit', v_cfg.global_daily_limit
    );
  end if;

  select count(*)::integer into v_used
  from public.ai_identify_logs
  where user_id = p_user_id
    and day = v_day
    and status in ('pending', 'ok');

  select coalesce(bonus_amount, 0) into v_bonus
  from public.ai_identify_daily_bonus
  where user_id = p_user_id and day = v_day;

  v_bonus := coalesce(v_bonus, 0);
  v_total_limit := v_cfg.daily_user_limit + v_bonus;

  if not v_is_admin and v_used >= v_total_limit then
    return jsonb_build_object(
      'ok', false,
      'error_code', 'AI_USER_LIMIT',
      'used_today', v_used,
      'total_limit', v_total_limit,
      'remaining', 0,
      'bonus_claimed', (v_bonus > 0),
      'bonus_unlock_amount', v_cfg.bonus_unlock_amount
    );
  end if;

  insert into public.ai_identify_logs (user_id, day, is_admin_call, status, model_used)
  values (p_user_id, v_day, v_is_admin, 'pending', v_cfg.model_name)
  returning id into v_log_id;

  v_used := v_used + 1;
  if not v_is_admin then
    v_global_used := v_global_used + 1;
  end if;

  return jsonb_build_object(
    'ok', true,
    'log_id', v_log_id,
    'model_name', v_cfg.model_name,
    'is_admin', v_is_admin,
    'daily_limit', v_cfg.daily_user_limit,
    'bonus_claimed', (v_bonus > 0),
    'bonus_amount', v_bonus,
    'bonus_unlock_amount', v_cfg.bonus_unlock_amount,
    'used_today', v_used,
    'total_limit', v_total_limit,
    'remaining', case when v_is_admin then 999 else greatest(0, v_total_limit - v_used) end,
    'global_used_today', v_global_used,
    'global_limit', v_cfg.global_daily_limit
  );
end;
$$;

revoke all on function public.ai_identify_consume_quota(uuid) from public, anon, authenticated;
grant execute on function public.ai_identify_consume_quota(uuid) to service_role;

-- 8. 伺服器端寫回 AI 識別結果（僅限 Edge Function service_role 呼叫）
--    若上游 API 錯誤標記 status='error'，將自動退回該次配額不扣用戶次數。
create or replace function public.ai_identify_complete_log(
  p_log_id uuid,
  p_status text,
  p_is_fish_photo boolean default null,
  p_multiple_fish boolean default false,
  p_top_species text default null,
  p_in_catalog boolean default null,
  p_confidence text default null,
  p_hazard_level text default 'none',
  p_candidates jsonb default '[]'::jsonb,
  p_model_used text default null,
  p_latency_ms integer default null,
  p_error_code text default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.ai_identify_logs
  set status = case when p_status in ('ok', 'error') then p_status else 'error' end,
      is_fish_photo = p_is_fish_photo,
      multiple_fish = coalesce(p_multiple_fish, false),
      top_species = left(nullif(btrim(coalesce(p_top_species, '')), ''), 60),
      in_catalog = p_in_catalog,
      confidence = case when p_confidence in ('high', 'medium', 'low') then p_confidence else null end,
      hazard_level = case when p_hazard_level in ('none', 'food', 'toxic') then p_hazard_level else 'none' end,
      candidates = coalesce(p_candidates, '[]'::jsonb),
      model_used = coalesce(nullif(btrim(coalesce(p_model_used, '')), ''), model_used),
      latency_ms = case when p_latency_ms is not null and p_latency_ms >= 0 then p_latency_ms else null end,
      error_code = left(nullif(btrim(coalesce(p_error_code, '')), ''), 80)
  where id = p_log_id;
end;
$$;

revoke all on function public.ai_identify_complete_log(uuid, text, boolean, boolean, text, boolean, text, text, jsonb, text, integer, text) from public, anon, authenticated;
grant execute on function public.ai_identify_complete_log(uuid, text, boolean, boolean, text, boolean, text, text, jsonb, text, integer, text) to service_role;

-- 9. 提交魚獲後回寫最終確認魚種，並於用戶已授權時自動寫入訓練樣本庫（計入首頁進度條）
create or replace function public.ai_identify_link_catch(
  p_log_id uuid default null,
  p_final_species text default null,
  p_catch_id uuid default null,
  p_storage_path text default null,
  p_submit_training boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_final text := left(nullif(btrim(coalesce(p_final_species, '')), ''), 60);
  v_path text := nullif(btrim(coalesce(p_storage_path, '')), '');
  v_predicted text := null;
  v_consented boolean := false;
  v_sample_saved boolean := false;
begin
  if v_uid is null then
    raise exception 'AUTH_REQUIRED' using errcode = '42501';
  end if;

  if p_log_id is not null and v_final is not null then
    update public.ai_identify_logs
    set final_species = v_final,
        user_corrected = case
          when top_species is null then null
          else (top_species <> v_final)
        end,
        catch_id = coalesce(p_catch_id, catch_id)
    where id = p_log_id
      and user_id = v_uid
    returning top_species into v_predicted;
  end if;

  if coalesce(p_submit_training, false)
     and v_final is not null
     and v_final not in ('待補魚種', '其他')
     and v_path is not null
     and v_path like (v_uid::text || '/%')
     and to_regclass('public.ai_fish_samples') is not null then

    if to_regclass('public.ai_training_consent') is not null then
      execute 'select coalesce(consent, false) from public.ai_training_consent where user_id = $1'
        into v_consented using v_uid;
    end if;

    if coalesce(v_consented, false) then
      execute $q$
        insert into public.ai_fish_samples (user_id, species, storage_path, source, catch_id, ai_predicted_species)
        values ($1, $2, $3, 'trip_auto', $4, $5)
      $q$ using v_uid, v_final, v_path, p_catch_id, v_predicted;
      v_sample_saved := true;
    end if;
  end if;

  return jsonb_build_object(
    'linked', (p_log_id is not null and v_final is not null),
    'sample_saved', v_sample_saved
  );
end;
$$;

revoke all on function public.ai_identify_link_catch(uuid, text, uuid, text, boolean) from public, anon, authenticated;
grant execute on function public.ai_identify_link_catch(uuid, text, uuid, text, boolean) to authenticated;

-- 10. 升級管理後台樣本列表 RPC：加入 source（home_upload / trip_auto）與來源分項統計
create or replace function public.ai_fish_samples_admin_list(
  p_species text default null,
  p_limit integer default 60,
  p_offset integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_species text := nullif(btrim(coalesce(p_species, '')), '');
  v_limit integer := least(greatest(coalesce(p_limit, 60), 1), 120);
  v_offset integer := greatest(coalesce(p_offset, 0), 0);
  v_today date := (now() at time zone 'Asia/Hong_Kong')::date;
  v_result jsonb;
begin
  if not coalesce((select public.is_admin()), false) then
    raise exception 'FORBIDDEN' using errcode = '42501';
  end if;

  if to_regclass('public.ai_fish_samples') is null then
    return jsonb_build_object('enabled', false, 'total', 0, 'goal', 3000, 'species_counts', '[]'::jsonb, 'items', '[]'::jsonb);
  end if;

  execute $q$
    select jsonb_build_object(
      'enabled', true,
      'total', (select count(*)::int from public.ai_fish_samples where status <> 'rejected'),
      'goal', 3000,
      'today', (select count(*)::int from public.ai_fish_samples where status <> 'rejected' and (created_at at time zone 'Asia/Hong_Kong')::date = $1),
      'contributors', (select count(distinct user_id)::int from public.ai_fish_samples where status <> 'rejected'),
      'home_count', (select count(*)::int from public.ai_fish_samples where status <> 'rejected' and coalesce(source, 'home_upload') = 'home_upload'),
      'trip_auto_count', (select count(*)::int from public.ai_fish_samples where status <> 'rejected' and source = 'trip_auto'),
      'species_counts', coalesce((
        select jsonb_agg(jsonb_build_object('species', s.species, 'count', s.cnt) order by s.cnt desc, s.species asc)
        from (
          select species, count(*)::int as cnt
          from public.ai_fish_samples
          where status <> 'rejected'
          group by species
        ) s
      ), '[]'::jsonb),
      'items', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', i.id,
          'species', i.species,
          'storage_path', i.storage_path,
          'status', i.status,
          'source', coalesce(i.source, 'home_upload'),
          'ai_predicted_species', i.ai_predicted_species,
          'created_at', i.created_at,
          'user_id', i.user_id,
          'display_name', i.display_name
        ) order by i.created_at desc)
        from (
          select a.id, a.species, a.storage_path, a.status, a.source, a.ai_predicted_species, a.created_at, a.user_id,
                 coalesce(nullif(btrim(u.display_name), ''), '匿名釣友') as display_name
          from public.ai_fish_samples a
          left join public.users u on u.id = a.user_id
          where a.status <> 'rejected'
            and ($2 is null or a.species = $2)
          order by a.created_at desc
          limit $3 offset $4
        ) i
      ), '[]'::jsonb)
    )
  $q$ into v_result using v_today, v_species, v_limit, v_offset;

  return v_result;
end;
$$;

revoke all on function public.ai_fish_samples_admin_list(text, integer, integer) from public, anon, authenticated;
grant execute on function public.ai_fish_samples_admin_list(text, integer, integer) to authenticated;

-- 11. 管理後台：實時 AI 認魚（Beta）14 日營運與安全熔斷概覽
create or replace function public.admin_ai_identify_overview(p_days integer default 14)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_days integer := least(greatest(coalesce(p_days, 14), 1), 90);
  v_today date := (now() at time zone 'Asia/Hong_Kong')::date;
  v_since date := v_today - (v_days - 1);
  v_cfg record;
  v_today_global integer := 0;
  v_today_all integer := 0;
  v_total_ok integer := 0;
  v_total_err integer := 0;
  v_unique_users integer := 0;
  v_fish_ok integer := 0;
  v_toxic_alerts integer := 0;
  v_food_alerts integer := 0;
  v_linked integer := 0;
  v_corrected integer := 0;
  v_avg_ms integer := 0;
  v_bonus_merchant integer := 0;
  v_bonus_sample integer := 0;
  v_top_species jsonb;
  v_daily jsonb;
begin
  if not coalesce((select public.is_admin()), false) then
    raise exception 'FORBIDDEN' using errcode = '42501';
  end if;

  select enabled, daily_user_limit, bonus_unlock_amount, global_daily_limit, model_name, updated_at
  into v_cfg
  from public.ai_identify_settings
  where id = 1;

  select count(*)::integer into v_today_global
  from public.ai_identify_logs
  where day = v_today and is_admin_call = false and status in ('pending', 'ok');

  select count(*)::integer into v_today_all
  from public.ai_identify_logs
  where day = v_today and status in ('pending', 'ok');

  select
    count(*) filter (where status = 'ok')::integer,
    count(*) filter (where status = 'error')::integer,
    count(distinct user_id) filter (where status = 'ok')::integer,
    count(*) filter (where status = 'ok' and is_fish_photo = true)::integer,
    count(*) filter (where status = 'ok' and hazard_level = 'toxic')::integer,
    count(*) filter (where status = 'ok' and hazard_level = 'food')::integer,
    count(*) filter (where status = 'ok' and final_species is not null)::integer,
    count(*) filter (where status = 'ok' and user_corrected = true)::integer,
    coalesce(round(avg(latency_ms) filter (where status = 'ok' and latency_ms is not null))::integer, 0)
  into v_total_ok, v_total_err, v_unique_users, v_fish_ok, v_toxic_alerts, v_food_alerts, v_linked, v_corrected, v_avg_ms
  from public.ai_identify_logs
  where day between v_since and v_today
    and is_admin_call = false;

  select
    count(*) filter (where bonus_type = 'merchant_browse')::integer,
    count(*) filter (where bonus_type = 'sample_upload')::integer
  into v_bonus_merchant, v_bonus_sample
  from public.ai_identify_daily_bonus
  where day between v_since and v_today;

  select coalesce(jsonb_agg(jsonb_build_object('species', t.sp, 'count', t.cnt) order by t.cnt desc, t.sp asc), '[]'::jsonb)
  into v_top_species
  from (
    select top_species as sp, count(*)::integer as cnt
    from public.ai_identify_logs
    where day between v_since and v_today
      and is_admin_call = false
      and status = 'ok'
      and top_species is not null
    group by top_species
    order by cnt desc, sp asc
    limit 10
  ) t;

  select coalesce(jsonb_agg(jsonb_build_object(
    'day', to_char(d.day, 'YYYY-MM-DD'),
    'calls', coalesce(l.calls, 0),
    'users', coalesce(l.users, 0)
  ) order by d.day desc), '[]'::jsonb)
  into v_daily
  from generate_series(v_since, v_today, interval '1 day') as d(day)
  left join (
    select day, count(*)::integer as calls, count(distinct user_id)::integer as users
    from public.ai_identify_logs
    where day between v_since and v_today
      and is_admin_call = false
      and status = 'ok'
    group by day
  ) l on l.day = d.day::date;

  return jsonb_build_object(
    'days', v_days,
    'today', to_char(v_today, 'YYYY-MM-DD'),
    'settings', jsonb_build_object(
      'enabled', v_cfg.enabled,
      'daily_user_limit', v_cfg.daily_user_limit,
      'bonus_unlock_amount', v_cfg.bonus_unlock_amount,
      'global_daily_limit', v_cfg.global_daily_limit,
      'model_name', v_cfg.model_name,
      'updated_at', v_cfg.updated_at
    ),
    'today_global_calls', v_today_global,
    'today_all_calls', v_today_all,
    'total_ok', v_total_ok,
    'total_err', v_total_err,
    'unique_users', v_unique_users,
    'fish_ok', v_fish_ok,
    'toxic_alerts', v_toxic_alerts,
    'food_alerts', v_food_alerts,
    'linked_catches', v_linked,
    'corrected_count', v_corrected,
    'avg_latency_ms', v_avg_ms,
    'bonus_merchant_browse', v_bonus_merchant,
    'bonus_sample_upload', v_bonus_sample,
    'top_species', v_top_species,
    'daily', v_daily
  );
end;
$$;

revoke all on function public.admin_ai_identify_overview(integer) from public, anon, authenticated;
grant execute on function public.admin_ai_identify_overview(integer) to authenticated;

-- 12. 管理後台：儲存 AI 認魚總開關、每日額度、安全熔斷上限與模型設定
create or replace function public.admin_ai_identify_settings_save(
  p_enabled boolean,
  p_daily_user_limit integer,
  p_bonus_unlock_amount integer,
  p_global_daily_limit integer,
  p_model_name text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_model text := lower(btrim(coalesce(p_model_name, 'gemini-3.5-flash-lite')));
  v_row record;
begin
  if not coalesce((select public.is_admin()), false) then
    raise exception 'FORBIDDEN' using errcode = '42501';
  end if;

  if v_model not in ('gemini-3.5-flash-lite', 'gemini-helium', 'gemini-3.1-flash-lite') then
    raise exception 'INVALID_MODEL' using errcode = '22023';
  end if;

  update public.ai_identify_settings
  set enabled = coalesce(p_enabled, true),
      daily_user_limit = least(greatest(coalesce(p_daily_user_limit, 5), 1), 50),
      bonus_unlock_amount = least(greatest(coalesce(p_bonus_unlock_amount, 2), 0), 10),
      global_daily_limit = least(greatest(coalesce(p_global_daily_limit, 250), 10), 50000),
      model_name = v_model,
      updated_at = now()
  where id = 1
  returning * into v_row;

  if to_regprocedure('public.admin_log(text,text,text,jsonb)') is not null then
    perform public.admin_log(
      'ai_identify_settings_update',
      'ai_identify_settings',
      '1',
      jsonb_build_object(
        'enabled', v_row.enabled,
        'daily_user_limit', v_row.daily_user_limit,
        'bonus_unlock_amount', v_row.bonus_unlock_amount,
        'global_daily_limit', v_row.global_daily_limit,
        'model_name', v_row.model_name
      )
    );
  end if;

  return jsonb_build_object(
    'enabled', v_row.enabled,
    'daily_user_limit', v_row.daily_user_limit,
    'bonus_unlock_amount', v_row.bonus_unlock_amount,
    'global_daily_limit', v_row.global_daily_limit,
    'model_name', v_row.model_name,
    'updated_at', v_row.updated_at
  );
end;
$$;

revoke all on function public.admin_ai_identify_settings_save(boolean, integer, integer, integer, text) from public, anon, authenticated;
grant execute on function public.admin_ai_identify_settings_save(boolean, integer, integer, integer, text) to authenticated;

commit;
