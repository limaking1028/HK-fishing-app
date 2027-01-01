-- ============================================================
-- rollback-v237-entry-analytics-v19.sql
-- 回滾 V1.9 新增之入口點擊 key（恢復至 V1.8 白名單）
-- ============================================================

begin;

delete from public.app_entry_clicks
where entry_key in (
  'ai_home_open',
  'ai_home_to_record',
  'ai_home_donate_sample',
  'map_public_spot_open',
  'map_spot_start_trip',
  'map_spot_nav'
);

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
      'guest_browse_click'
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
    'guest_browse_click'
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

commit;
