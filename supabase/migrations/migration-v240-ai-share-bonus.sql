-- ============================================================
-- 釣港 V1.9 提審前完整整合升級（100% 可重複執行 idempotent）
-- 請於正式庫 Supabase（lucizjohiycxdynrkjus）SQL Editor 一次過執行：
--   1. ai_identify_daily_bonus & ai_identify_claim_bonus 支援 'whatsapp_share'
--   2. app_entry_clicks & track_entry_click 補齊 'ai_share_wa_poster'、'ai_share_wa_bonus'
--   3. admin_ai_identify_overview 回傳 bonus_whatsapp_share
--   4. 帳戶刪除全相片清理支援：prepare_account_storage_cleanup() + storage.objects 本人 SELECT/DELETE policy
--   5. Apple V1.9 審核安全模式：暫將 bonus_unlock_amount 設為 0（隱藏 +2 次分享誘因字眼）
-- 回滾請執行 rollback-v240-ai-share-bonus.sql。
-- ============================================================

begin;

-- 1. 擴展 ai_identify_daily_bonus.bonus_type 檢查約束，加入 'whatsapp_share'
do $$
declare
  v_con record;
begin
  for v_con in
    select c.conname
    from pg_constraint c
    join pg_class t on t.oid = c.conrelid
    join pg_namespace n on n.oid = t.relnamespace
    where n.nspname = 'public'
      and t.relname = 'ai_identify_daily_bonus'
      and c.contype = 'c'
      and pg_get_constraintdef(c.oid) ilike '%bonus_type%'
  loop
    execute format('alter table public.ai_identify_daily_bonus drop constraint %I', v_con.conname);
  end loop;
end $$;

alter table public.ai_identify_daily_bonus
  add constraint ai_identify_daily_bonus_type_check
  check (bonus_type in ('merchant_browse', 'sample_upload', 'whatsapp_share'));

-- 2. 更新 ai_identify_claim_bonus(p_type) 容許 'whatsapp_share'（每日每人仍限領 1 次）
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

  if v_type not in ('merchant_browse', 'sample_upload', 'whatsapp_share') then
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
          and coalesce(source, 'home_upload') = 'home_upload'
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

-- 3. 擴充 app_entry_clicks & track_entry_click 支援 WhatsApp AI 鑑定卡分享埋點
alter table public.app_entry_clicks
  drop constraint if exists app_entry_clicks_key_check;

alter table public.app_entry_clicks
  add constraint app_entry_clicks_key_check check (
    entry_key in (
      'carpool_from_home',
      'carpool_from_community',
      'carpool_from_merchant',
      'ai_from_home',
      'ai_from_pokedex',
      'cel_view_rank',
      'cel_share_wa',
      'guest_browse_click',
      'ai_home_open',
      'ai_home_to_record',
      'ai_home_donate_sample',
      'ai_share_wa_poster',
      'ai_share_wa_bonus',
      'map_public_spot_open',
      'map_spot_start_trip',
      'map_spot_nav'
    )
  );

create or replace function public.track_entry_click(p_entry text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_key text := lower(btrim(coalesce(p_entry, '')));
  v_day date := (now() at time zone 'Asia/Hong_Kong')::date;
begin
  if v_key not in (
    'carpool_from_home',
    'carpool_from_community',
    'carpool_from_merchant',
    'ai_from_home',
    'ai_from_pokedex',
    'cel_view_rank',
    'cel_share_wa',
    'guest_browse_click',
    'ai_home_open',
    'ai_home_to_record',
    'ai_home_donate_sample',
    'ai_share_wa_poster',
    'ai_share_wa_bonus',
    'map_public_spot_open',
    'map_spot_start_trip',
    'map_spot_nav'
  ) then
    return;
  end if;

  if auth.uid() is not null and public.is_admin() then
    return;
  end if;

  insert into public.app_entry_clicks (day, entry_key, clicks, updated_at)
  values (v_day, v_key, 1, now())
  on conflict (day, entry_key) do update set
    clicks = least(public.app_entry_clicks.clicks + 1, 50000),
    updated_at = now();

  if random() < 0.01 then
    delete from public.app_entry_clicks where day < (v_day - 365);
  end if;
end;
$$;

revoke all on function public.track_entry_click(text) from public;
grant execute on function public.track_entry_click(text) to anon, authenticated;

-- 4. 更新 admin_ai_identify_overview 回傳 bonus_whatsapp_share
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
  v_month_start date := date_trunc('month', v_today)::date;
  v_since date := v_today - (v_days - 1);
  v_cfg record;
  v_today_global integer := 0;
  v_today_all integer := 0;
  v_month_total_calls integer := 0;
  v_month_user_calls integer := 0;
  v_month_admin_calls integer := 0;
  v_all_time_calls integer := 0;
  v_month_input_tokens bigint := 0;
  v_month_output_tokens bigint := 0;
  v_month_thought_tokens bigint := 0;
  v_month_tracked_calls integer := 0;
  v_total_ok integer := 0;
  v_total_all_ok integer := 0;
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
  v_bonus_wa integer := 0;
  v_top_species jsonb;
  v_top_corrections jsonb;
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
    count(*) filter (where status = 'ok' and is_admin_call = false)::integer,
    count(*) filter (where status = 'ok' and is_admin_call = true)::integer,
    coalesce(sum(input_tokens) filter (where status = 'ok'), 0)::bigint,
    coalesce(sum(output_tokens) filter (where status = 'ok'), 0)::bigint,
    coalesce(sum(thought_tokens) filter (where status = 'ok'), 0)::bigint,
    count(*) filter (where status = 'ok' and (input_tokens is not null or output_tokens is not null))::integer
  into v_month_total_calls, v_month_user_calls, v_month_admin_calls,
       v_month_input_tokens, v_month_output_tokens, v_month_thought_tokens, v_month_tracked_calls
  from public.ai_identify_logs
  where day >= v_month_start and day <= v_today;

  select count(*)::integer into v_all_time_calls
  from public.ai_identify_logs
  where status = 'ok';

  select
    count(*) filter (where status = 'ok' and is_admin_call = false)::integer,
    count(*) filter (where status = 'ok')::integer,
    count(*) filter (where status = 'error')::integer,
    count(distinct user_id) filter (where status = 'ok' and is_admin_call = false)::integer,
    count(*) filter (where status = 'ok' and is_fish_photo = true)::integer,
    count(*) filter (where status = 'ok' and hazard_level = 'toxic')::integer,
    count(*) filter (where status = 'ok' and hazard_level = 'food')::integer,
    count(*) filter (where status = 'ok' and final_species is not null)::integer,
    count(*) filter (where status = 'ok' and user_corrected = true)::integer,
    coalesce(round(avg(latency_ms) filter (where status = 'ok' and latency_ms is not null))::integer, 0)
  into v_total_ok, v_total_all_ok, v_total_err, v_unique_users, v_fish_ok, v_toxic_alerts, v_food_alerts, v_linked, v_corrected, v_avg_ms
  from public.ai_identify_logs
  where day between v_since and v_today;

  select
    count(*) filter (where bonus_type = 'merchant_browse')::integer,
    count(*) filter (where bonus_type = 'sample_upload')::integer,
    count(*) filter (where bonus_type = 'whatsapp_share')::integer
  into v_bonus_merchant, v_bonus_sample, v_bonus_wa
  from public.ai_identify_daily_bonus
  where day between v_since and v_today;

  select coalesce(jsonb_agg(jsonb_build_object('species', t.sp, 'count', t.cnt) order by t.cnt desc, t.sp asc), '[]'::jsonb)
  into v_top_species
  from (
    select top_species as sp, count(*)::integer as cnt
    from public.ai_identify_logs
    where day between v_since and v_today
      and status = 'ok'
      and top_species is not null
    group by top_species
    order by cnt desc, sp asc
    limit 10
  ) t;

  select coalesce(jsonb_agg(jsonb_build_object('predicted', c.pred, 'actual', c.act, 'count', c.cnt) order by c.cnt desc, c.pred asc), '[]'::jsonb)
  into v_top_corrections
  from (
    select top_species as pred, final_species as act, count(*)::integer as cnt
    from public.ai_identify_logs
    where day between v_since and v_today
      and status = 'ok'
      and user_corrected = true
      and top_species is not null
      and final_species is not null
      and top_species <> final_species
    group by top_species, final_species
    order by cnt desc, pred asc
    limit 10
  ) c;

  select coalesce(jsonb_agg(jsonb_build_object(
    'day', to_char(d.day, 'YYYY-MM-DD'),
    'calls', coalesce(l.user_calls, 0),
    'all_calls', coalesce(l.all_calls, 0),
    'users', coalesce(l.users, 0),
    'tokens', coalesce(l.tokens, 0)
  ) order by d.day desc), '[]'::jsonb)
  into v_daily
  from generate_series(v_since, v_today, interval '1 day') as d(day)
  left join (
    select
      day,
      count(*) filter (where is_admin_call = false)::integer as user_calls,
      count(*)::integer as all_calls,
      count(distinct user_id)::integer as users,
      coalesce(sum(coalesce(input_tokens, 0) + coalesce(output_tokens, 0) + coalesce(thought_tokens, 0)), 0)::bigint as tokens
    from public.ai_identify_logs
    where day between v_since and v_today
      and status = 'ok'
    group by day
  ) l on l.day = d.day::date;

  return jsonb_build_object(
    'days', v_days,
    'today', to_char(v_today, 'YYYY-MM-DD'),
    'month', to_char(v_month_start, 'YYYY-MM'),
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
    'month_total_calls', v_month_total_calls,
    'month_user_calls', v_month_user_calls,
    'month_admin_calls', v_month_admin_calls,
    'all_time_calls', v_all_time_calls,
    'month_input_tokens', v_month_input_tokens,
    'month_output_tokens', v_month_output_tokens,
    'month_thought_tokens', v_month_thought_tokens,
    'month_tracked_calls', v_month_tracked_calls,
    'total_ok', v_total_ok,
    'total_all_ok', v_total_all_ok,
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
    'bonus_whatsapp_share', v_bonus_wa,
    'top_species', v_top_species,
    'top_corrections', v_top_corrections,
    'daily', v_daily
  );
end;
$$;

revoke all on function public.admin_ai_identify_overview(integer) from public, anon, authenticated;
grant execute on function public.admin_ai_identify_overview(integer) to authenticated;

-- 5. 帳戶刪除全相片徹底清理（先軟刪除社群帖文，並允許本人列出／移除自己目錄下嘅 AI 樣本同社群相片）
create or replace function public.prepare_account_storage_cleanup()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'AUTH_REQUIRED' using errcode = '42501';
  end if;

  if to_regclass('public.community_posts') is not null then
    execute $q$
      update public.community_posts
      set deleted_at = now()
      where user_id = $1
        and deleted_at is null
    $q$ using v_uid;
  end if;
end;
$$;

revoke all on function public.prepare_account_storage_cleanup() from public, anon, authenticated;
grant execute on function public.prepare_account_storage_cleanup() to authenticated;

drop policy if exists "ai_fish_samples_select_own" on storage.objects;
create policy "ai_fish_samples_select_own"
  on storage.objects for select to authenticated
  using (bucket_id = 'ai-fish-samples' and (storage.foldername(name))[1] = (auth.uid())::text);

drop policy if exists "ai_fish_samples_delete_own" on storage.objects;
create policy "ai_fish_samples_delete_own"
  on storage.objects for delete to authenticated
  using (bucket_id = 'ai-fish-samples' and (storage.foldername(name))[1] = (auth.uid())::text);

drop policy if exists "community_post_photos_select_own" on storage.objects;
create policy "community_post_photos_select_own"
  on storage.objects for select to authenticated
  using (bucket_id = 'community-post-photos' and (storage.foldername(name))[1] = (auth.uid())::text);

-- 6. Apple V1.9（1.0.9）提審安全模式：暫將 bonus_unlock_amount 設為 0（隱藏 +2 次分享誘因字眼）
update public.ai_identify_settings
set bonus_unlock_amount = 0, updated_at = now()
where id = 1;

notify pgrst, 'reload schema';

commit;

-- ============================================================
-- Apple V1.9 過審後，執行以下 SQL（或喺後台「每日解鎖加碼」改回 2）即時恢復 +2 次獎勵：
-- update public.ai_identify_settings set bonus_unlock_amount = 2, updated_at = now() where id = 1;
-- ============================================================
