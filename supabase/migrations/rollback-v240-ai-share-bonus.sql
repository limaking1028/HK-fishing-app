-- ============================================================
-- 釣港 V1.9 回滾：還原 ai_identify_claim_bonus、track_entry_click、
-- admin_ai_identify_overview、storage policy 及 bonus_unlock_amount = 2。
-- ============================================================

begin;

-- 1. 還原 ai_identify_claim_bonus(p_type) 至 V1.8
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

-- 2. 還原 track_entry_click 白名單（保留既有資料，避免 constraint error）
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

-- 3. 移除帳戶刪除暫時清理輔助與本人 storage policy
drop policy if exists "ai_fish_samples_select_own" on storage.objects;
drop policy if exists "ai_fish_samples_delete_own" on storage.objects;
drop policy if exists "community_post_photos_select_own" on storage.objects;
drop function if exists public.prepare_account_storage_cleanup();

-- 4. 還原 bonus_unlock_amount = 2
update public.ai_identify_settings
set bonus_unlock_amount = 2, updated_at = now()
where id = 1;

notify pgrst, 'reload schema';

commit;
