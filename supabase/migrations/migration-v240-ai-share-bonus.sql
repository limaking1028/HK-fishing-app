-- ============================================================
-- 釣港 V1.9：AI 認魚分享 WhatsApp 免費加碼 +2 次（每日限領 1 次）
-- 可重複執行（idempotent）。回滾請執行 rollback-v240-ai-share-bonus.sql。
-- 依賴：public.ai_identify_daily_bonus、public.ai_identify_settings、public.ai_identify_quota_status()。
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

commit;
