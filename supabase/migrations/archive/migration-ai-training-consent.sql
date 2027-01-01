begin;

-- public.users 允許用戶更新自己嘅個人資料，授權記錄獨立由 RPC 管理。
create table if not exists public.ai_training_consent (
  user_id uuid primary key references auth.users(id) on delete cascade,
  consent boolean not null default false,
  version text,
  updated_at timestamptz
);

alter table public.ai_training_consent enable row level security;
revoke all on table public.ai_training_consent from public, anon, authenticated;

create or replace function public.ai_training_consent_get()
returns table (consent boolean, version text, updated_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  return query
    select coalesce(c.consent, false),
      case when c.updated_at is not null then c.version end, c.updated_at
    from (select uid as id) u
    left join public.ai_training_consent c on c.user_id = u.id;
end;
$$;

create or replace function public.ai_training_consent_set(p_consent boolean, p_version text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := auth.uid();
  trimmed_version text := btrim(p_version);
begin
  if uid is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if p_consent is null or trimmed_version is null or char_length(trimmed_version) not between 1 and 64
      or trimmed_version !~ '[^[:space:]]' then
    raise exception 'Consent and a version of 1 to 64 characters are required' using errcode = '22023';
  end if;
  insert into public.ai_training_consent (user_id, consent, version, updated_at)
  values (uid, p_consent, trimmed_version, now())
  on conflict (user_id) do update
    set consent = excluded.consent, version = excluded.version, updated_at = excluded.updated_at;
end;
$$;

revoke all on function public.ai_training_consent_get() from public, anon, authenticated;
revoke all on function public.ai_training_consent_set(boolean, text) from public, anon, authenticated;
grant execute on function public.ai_training_consent_get() to authenticated;
grant execute on function public.ai_training_consent_set(boolean, text) to authenticated;

commit;
