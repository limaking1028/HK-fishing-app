begin;

create schema if not exists store_sync_private;
revoke all on schema store_sync_private from public, anon, authenticated;

create table if not exists store_sync_private.apple_sync_config (
  singleton boolean primary key default true check (singleton),
  token_hash bytea not null check (octet_length(token_hash) = 32),
  snapshot_ready boolean not null default false
);

create table if not exists store_sync_private.apple_download_days (
  day date primary key,
  processing_day date not null check (processing_day >= day + 2),
  first_time_total bigint not null check (first_time_total >= 0)
);

alter table store_sync_private.apple_sync_config enable row level security;
alter table store_sync_private.apple_download_days enable row level security;

-- This endpoint can update Apple aggregates only. The credential is distinct
-- from the project's service role and no reporting data is returned.
create or replace function public.sync_apple_downloads(
  p_token text, p_days jsonb, p_snapshot_ready boolean default false
) returns boolean language plpgsql security definer set search_path = '' as $$
declare
  ready boolean;
  supplied_hash bytea;
begin
  if coalesce(octet_length(p_token), 0) <> 64 then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  supplied_hash := sha256(convert_to(p_token, 'UTF8'));
  select c.snapshot_ready into ready from store_sync_private.apple_sync_config c
    where c.singleton and c.token_hash = supplied_hash;
  if not found then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if jsonb_typeof(p_days) is distinct from 'array' or jsonb_array_length(p_days) > 5000 then
    raise exception 'invalid reporting batch';
  end if;
  if jsonb_array_length(p_days) = 0 then
    return ready;
  end if;

  -- Serialize writes and check for a credential rotation while waiting.
  select c.snapshot_ready into ready from store_sync_private.apple_sync_config c
    where c.singleton and c.token_hash = supplied_hash for update;
  if not found then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  insert into store_sync_private.apple_download_days (day, processing_day, first_time_total)
    select day, processing_day, first_time_total
    from jsonb_to_recordset(p_days) as r(day date, processing_day date, first_time_total bigint)
  on conflict (day) do update
    set processing_day = excluded.processing_day, first_time_total = excluded.first_time_total
    where excluded.processing_day >= apple_download_days.processing_day;

  if p_snapshot_ready and not ready then
    update store_sync_private.apple_sync_config set snapshot_ready = true where singleton;
    ready := true;
  end if;
  if ready then
    insert into public.admin_store_download_totals (platform, first_time_total, through_day)
      select 'apple', sum(first_time_total), max(day) from store_sync_private.apple_download_days
    on conflict (platform) do update
      set first_time_total = excluded.first_time_total, through_day = excluded.through_day, imported_at = now()
      where excluded.through_day >= admin_store_download_totals.through_day;
  end if;
  return ready;
end;
$$;

revoke all on function public.sync_apple_downloads(text,jsonb,boolean) from public, anon, authenticated;
grant execute on function public.sync_apple_downloads(text,jsonb,boolean) to anon;

commit;
