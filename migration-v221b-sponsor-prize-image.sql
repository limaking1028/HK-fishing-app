-- Apply after migration-v221-lb-sponsor-contest.sql.
begin;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('leaderboard-sponsor', 'leaderboard-sponsor', true, 5242880,
  array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;

-- The public bucket serves object URLs without a SELECT policy. Admins can
-- also select object rows for Storage operations that need metadata access.
drop policy if exists leaderboard_sponsor_admin_select on storage.objects;
create policy leaderboard_sponsor_admin_select on storage.objects for select to authenticated
  using (bucket_id = 'leaderboard-sponsor' and public.is_admin() is true);

drop policy if exists leaderboard_sponsor_admin_insert on storage.objects;
create policy leaderboard_sponsor_admin_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'leaderboard-sponsor' and public.is_admin() is true);

drop policy if exists leaderboard_sponsor_admin_update on storage.objects;
create policy leaderboard_sponsor_admin_update on storage.objects for update to authenticated
  using (bucket_id = 'leaderboard-sponsor' and public.is_admin() is true)
  with check (bucket_id = 'leaderboard-sponsor' and public.is_admin() is true);

drop policy if exists leaderboard_sponsor_admin_delete on storage.objects;
create policy leaderboard_sponsor_admin_delete on storage.objects for delete to authenticated
  using (bucket_id = 'leaderboard-sponsor' and public.is_admin() is true);

drop function if exists public.admin_set_leaderboard_sponsor(text, text, text, text, timestamptz, timestamptz);

create or replace function public.get_leaderboard_sponsor()
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object('shop_name', value->>'shop_name', 'address', value->>'address',
    'prize', value->>'prize', 'link_url', value->>'link_url', 'prize_image_url', value->>'prize_image_url')
  from public.app_config
  where key = 'leaderboard_sponsor'
    and btrim(value->>'shop_name') <> ''
    and (value->>'starts_at')::timestamptz < (value->>'ends_at')::timestamptz
    and now() between (value->>'starts_at')::timestamptz and (value->>'ends_at')::timestamptz;
$$;

create or replace function public.admin_get_leaderboard_sponsor()
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if public.is_admin() is not true then raise exception 'forbidden'; end if;
  return (select jsonb_build_object('prize_image_url', null) || value from public.app_config where key = 'leaderboard_sponsor');
end $$;

create or replace function public.admin_set_leaderboard_sponsor(
  p_shop_name text, p_address text, p_prize text, p_link_url text,
  p_starts_at timestamptz, p_ends_at timestamptz, p_prize_image_url text default null
)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  shop text := btrim(coalesce(p_shop_name, ''));
  address text := btrim(coalesce(p_address, ''));
  prize text := btrim(coalesce(p_prize, ''));
  link text := btrim(coalesce(p_link_url, ''));
  image_url text := nullif(btrim(p_prize_image_url), '');
  auth_issuer text := auth.jwt()->>'iss';
  image_prefix text;
  config jsonb;
begin
  if public.is_admin() is not true then raise exception 'forbidden'; end if;
  if greatest(char_length(shop), char_length(address), char_length(prize)) > 80
    or char_length(link) > 200 then raise exception 'text_too_long'; end if;
  if link <> '' and (link !~* '^https://[[:alnum:]]' or link ~ '[[:space:][:cntrl:]]'
    or strpos(link, chr(92)) > 0) then raise exception 'invalid_https_url'; end if;
  if image_url is not null then
    -- Auth JWT issuer identifies the current project for both hosted environments.
    if auth_issuer is null or auth_issuer !~ '^https://[a-z0-9]+[.]supabase[.]co/auth/v1$' then
      raise exception 'invalid_image_url';
    end if;
    image_prefix := left(auth_issuer, -length('/auth/v1')) || '/storage/v1/object/public/leaderboard-sponsor/';
    if char_length(image_url) > 300 or not starts_with(image_url, image_prefix)
      or substr(image_url, length(image_prefix) + 1) !~ '^[A-Za-z0-9_-][A-Za-z0-9_.-]*$' then
      raise exception 'invalid_image_url';
    end if;
  end if;
  if shop <> '' and p_starts_at >= p_ends_at then raise exception 'invalid_date_range'; end if;

  config := jsonb_build_object('shop_name', shop, 'address', address, 'prize', prize,
    'link_url', nullif(link, ''), 'starts_at', p_starts_at, 'ends_at', p_ends_at, 'prize_image_url', image_url);
  insert into public.app_config (key, value, updated_at) values ('leaderboard_sponsor', config, now())
  on conflict (key) do update set value = excluded.value, updated_at = excluded.updated_at;
  perform public.admin_log(
    case when shop <> '' and p_starts_at is not null and p_ends_at is not null
      then 'sponsor_on' else 'sponsor_off' end,
    'config', 'leaderboard_sponsor', config);
  return config;
end $$;

revoke all on function public.get_leaderboard_sponsor() from public;
grant execute on function public.get_leaderboard_sponsor() to anon, authenticated;

revoke all on function public.admin_get_leaderboard_sponsor(),
  public.admin_set_leaderboard_sponsor(text, text, text, text, timestamptz, timestamptz, text) from public, anon;
grant execute on function public.admin_get_leaderboard_sponsor(),
  public.admin_set_leaderboard_sponsor(text, text, text, text, timestamptz, timestamptz, text) to authenticated;

notify pgrst, 'reload schema';

commit;
