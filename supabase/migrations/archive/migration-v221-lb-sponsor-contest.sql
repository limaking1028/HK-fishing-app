begin;

insert into public.app_config (key, value) values
  ('leaderboard_sponsor', '{}'::jsonb),
  ('leaderboard_contest', '{"visible":true,"title":"釣港首次釣魚比賽即將開始","subtitle":"","starts_at":null}'::jsonb)
on conflict (key) do nothing;

create or replace function public.get_leaderboard_sponsor()
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object('shop_name', value->>'shop_name', 'address', value->>'address',
    'prize', value->>'prize', 'link_url', value->>'link_url')
  from public.app_config
  where key = 'leaderboard_sponsor'
    and btrim(value->>'shop_name') <> ''
    and (value->>'starts_at')::timestamptz < (value->>'ends_at')::timestamptz
    and now() between (value->>'starts_at')::timestamptz and (value->>'ends_at')::timestamptz;
$$;

create or replace function public.get_leaderboard_contest()
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object('title', value->>'title', 'subtitle', value->>'subtitle',
    'starts_at', value->>'starts_at')
  from public.app_config
  where key = 'leaderboard_contest' and value->'visible' = 'true'::jsonb;
$$;

create or replace function public.admin_get_leaderboard_sponsor()
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if public.is_admin() is not true then raise exception 'forbidden'; end if;
  return (select value from public.app_config where key = 'leaderboard_sponsor');
end $$;

create or replace function public.admin_get_leaderboard_contest()
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if public.is_admin() is not true then raise exception 'forbidden'; end if;
  return (select value from public.app_config where key = 'leaderboard_contest');
end $$;

create or replace function public.admin_set_leaderboard_sponsor(
  p_shop_name text, p_address text, p_prize text, p_link_url text,
  p_starts_at timestamptz, p_ends_at timestamptz
)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  shop text := btrim(coalesce(p_shop_name, ''));
  address text := btrim(coalesce(p_address, ''));
  prize text := btrim(coalesce(p_prize, ''));
  link text := btrim(coalesce(p_link_url, ''));
  config jsonb;
begin
  if public.is_admin() is not true then raise exception 'forbidden'; end if;
  if greatest(char_length(shop), char_length(address), char_length(prize)) > 80
    or char_length(link) > 200 then raise exception 'text_too_long'; end if;
  if link <> '' and (link !~* '^https://[[:alnum:]]' or link ~ '[[:space:][:cntrl:]]'
    or strpos(link, chr(92)) > 0) then raise exception 'invalid_https_url'; end if;
  if shop <> '' and p_starts_at >= p_ends_at then raise exception 'invalid_date_range'; end if;

  config := jsonb_build_object('shop_name', shop, 'address', address, 'prize', prize,
    'link_url', nullif(link, ''), 'starts_at', p_starts_at, 'ends_at', p_ends_at);
  update public.app_config set value = config, updated_at = now() where key = 'leaderboard_sponsor';
  perform public.admin_log(
    case when shop <> '' and p_starts_at is not null and p_ends_at is not null
      then 'sponsor_on' else 'sponsor_off' end,
    'config', 'leaderboard_sponsor', config);
  return config;
end $$;

create or replace function public.admin_set_leaderboard_contest(
  p_visible boolean, p_title text, p_subtitle text, p_starts_at timestamptz
)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  visible boolean := coalesce(p_visible, false);
  title text := btrim(coalesce(p_title, ''));
  subtitle text := btrim(coalesce(p_subtitle, ''));
  config jsonb;
begin
  if public.is_admin() is not true then raise exception 'forbidden'; end if;
  if char_length(title) > 80 or char_length(subtitle) > 200 then raise exception 'text_too_long'; end if;
  if visible and title = '' then raise exception 'title_required'; end if;

  config := jsonb_build_object('visible', visible, 'title', title, 'subtitle', subtitle,
    'starts_at', p_starts_at);
  update public.app_config set value = config, updated_at = now() where key = 'leaderboard_contest';
  perform public.admin_log(case when visible then 'contest_on' else 'contest_off' end,
    'config', 'leaderboard_contest', config);
  return config;
end $$;

revoke all on function public.get_leaderboard_sponsor(), public.get_leaderboard_contest() from public;
grant execute on function public.get_leaderboard_sponsor(), public.get_leaderboard_contest() to anon, authenticated;

revoke all on function public.admin_get_leaderboard_sponsor(), public.admin_get_leaderboard_contest(),
  public.admin_set_leaderboard_sponsor(text, text, text, text, timestamptz, timestamptz),
  public.admin_set_leaderboard_contest(boolean, text, text, timestamptz) from public, anon;
grant execute on function public.admin_get_leaderboard_sponsor(), public.admin_get_leaderboard_contest(),
  public.admin_set_leaderboard_sponsor(text, text, text, text, timestamptz, timestamptz),
  public.admin_set_leaderboard_contest(boolean, text, text, timestamptz) to authenticated;

commit;
