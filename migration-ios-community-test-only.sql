-- TEST PROJECT ONLY: qyijyrcbzalvqiautvjf. NOT approved for production.
-- Founder must verify the dashboard project ref and review/approve before applying.
-- Requires public.catches(uuid id, user_id, species, photo_url, weight, weight_kg)
-- and public.is_admin(), public.is_banned(uuid) from the existing schema.
-- Community images are private DB bytes, not public Storage objects or signed URLs.
begin;

-- The database owner must provision the test marker separately. Read the
-- owner-controlled schema comment from the catalogue, not session settings.
do $test_database$
begin
  if not exists (
    select 1 from pg_catalog.pg_database d
    join pg_catalog.pg_namespace n on n.nspname = 'fishport_test_guard' and n.nspowner = d.datdba
    where d.datname = pg_catalog.current_database()
      and pg_catalog.pg_has_role(current_user, d.datdba, 'USAGE')
      and pg_catalog.obj_description(n.oid, 'pg_namespace') =
        ('fishport:test-project=qyijyrcbzalvqiautvjf;database-oid=' || d.oid::text)
  ) then
    raise exception 'Missing or wrong FishPort test database marker; migration aborted';
  end if;
end;
$test_database$;

create schema fishport_community;
revoke all on schema fishport_community from public, anon, authenticated;

create table fishport_community.posts (
  id uuid primary key default gen_random_uuid(),
  catch_id uuid not null references public.catches(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  species text not null,
  weight numeric,
  caption text,
  photo bytea,
  created_at timestamptz not null default clock_timestamp(),
  state text not null default 'published' check (state in ('published', 'withdrawn', 'hidden')),
  check ((state = 'published') = (photo is not null))
);
create unique index community_one_post on fishport_community.posts(catch_id) where state in ('published', 'hidden');
create index community_live_feed on fishport_community.posts(created_at desc, id desc) where state = 'published';
create table fishport_community.reports (
  post_id uuid not null references fishport_community.posts(id) on delete cascade,
  reporter_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default clock_timestamp(),
  primary key (post_id, reporter_id)
);
alter table fishport_community.posts enable row level security;
alter table fishport_community.reports enable row level security;
revoke all on all tables in schema fishport_community from public, anon, authenticated;

-- Big-endian PNG integer. Use only on bounds-checked input.
create function fishport_community.be32(b bytea, p integer) returns bigint
language sql immutable strict set search_path = '' as $$
  select (get_byte(b,p)::bigint << 24) | (get_byte(b,p+1)::bigint << 16)
       | (get_byte(b,p+2)::bigint << 8) | get_byte(b,p+3)::bigint;
$$;

-- Reject metadata (EXIF, text, profiles etc.) and trailing data even for direct RPC calls.
-- This is a container allowlist; it does not validate the decoded visual content.
create function fishport_community.clean_png(b bytea) returns boolean
language plpgsql immutable strict set search_path = '' as $$
declare
  i integer := 33; n bigint; k bytea; size integer := octet_length(b); saw_idat boolean := false;
begin
  if size < 57 or size > 1048576 then return false; end if;
  if substring(b from 1 for 16) <> decode('89504e470d0a1a0a0000000d49484452','hex') then return false; end if;
  if fishport_community.be32(b,16) not between 1 and 640
     or fishport_community.be32(b,20) not between 1 and 640
     or get_byte(b,24) <> 8 or get_byte(b,25) not in (2,6)
     or get_byte(b,26) <> 0 or get_byte(b,27) <> 0 or get_byte(b,28) <> 0 then return false; end if;
  while i + 12 <= size loop
    n := fishport_community.be32(b,i);
    if n > size - i - 12 then return false; end if;
    k := substring(b from i+5 for 4);
    if k = decode('49454e44','hex') then
      return saw_idat and n = 0 and i + 12 = size;
    end if;
    if k <> decode('49444154','hex') then return false; end if;
    if n > 0 then saw_idat := true; end if;
    i := i + 12 + n::integer;
  end loop;
  return false;
end;
$$;

create function fishport_community.require_actor() returns uuid
language plpgsql stable set search_path = '' as $$
declare actor uuid := auth.uid();
begin
  if actor is null or public.is_banned(actor) then raise exception using errcode='CM004', message='Not authorized'; end if;
  return actor;
end;
$$;

-- Only the test Edge Function may resolve the verified actor's source and publish.
create function public.community_catch_source(p_actor uuid, p_catch uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare source public.catches%rowtype;
begin
  if auth.role() is distinct from 'service_role' or p_actor is null or public.is_banned(p_actor) then
    raise exception using errcode='CM004', message='Not authorized';
  end if;
  select * into source from public.catches c where c.id=p_catch and c.user_id=p_actor;
  if not found or source.photo_url is null or not starts_with(source.photo_url,
    'https://qyijyrcbzalvqiautvjf.supabase.co/storage/v1/object/public/catch-photos/' || p_actor::text || '/') then
    raise exception using errcode='CM001', message='Catch not eligible';
  end if;
  if exists (select 1 from fishport_community.posts p where p.catch_id=p_catch and p.state in ('published','hidden')) then
    raise exception using errcode='CM003', message='Already published or hidden';
  end if;
  return jsonb_build_object('species',source.species,'weight',coalesce(source.weight_kg,round(source.weight * 0.60479,3)), 'photo_url',source.photo_url);
end;
$$;

create function public.community_catch_publish(p_actor uuid, p_catch uuid, p_species text, p_weight numeric, p_source text, p_png text, p_caption text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare snapshot jsonb; photo_bytes bytea; new_id uuid; caption_text text := nullif(btrim(p_caption),'');
begin
  if auth.role() is distinct from 'service_role' then
    raise exception using errcode='CM004', message='Not authorized';
  end if;
  perform 1 from public.catches c where c.id=p_catch and c.user_id=p_actor for share;
  snapshot := public.community_catch_source(p_actor,p_catch);
  if p_species is distinct from snapshot->>'species' or p_weight is distinct from (snapshot->>'weight')::numeric
    or p_source is distinct from snapshot->>'photo_url' then
    raise exception using errcode='CM002', message='Catch changed';
  end if;
  if char_length(caption_text) > 140 or caption_text ~ E'[\r\n]' or caption_text ~* '(https?:|www\.|[+-]?[0-9]{1,3}\.[0-9]+[[:space:]]*[,，/ ][[:space:]]*[+-]?[0-9]{1,3}\.[0-9]+)' then
    raise exception using errcode='CM005', message='Caption not allowed';
  end if;
  if p_png is null or char_length(p_png) > 1398104 or p_png !~ '^[A-Za-z0-9+/]+={0,2}$' then
    raise exception using errcode='CM005', message='Photo not allowed';
  end if;
  begin photo_bytes := decode(p_png,'base64');
  exception when invalid_parameter_value or invalid_text_representation then
    raise exception using errcode='CM005', message='Photo not allowed';
  end;
  if not fishport_community.clean_png(photo_bytes) then
    raise exception using errcode='CM005', message='Photo not allowed';
  end if;
  insert into fishport_community.posts(catch_id,owner_id,species,weight,caption,photo)
    values(p_catch,p_actor,snapshot->>'species',(snapshot->>'weight')::numeric,caption_text,photo_bytes)
    returning id into new_id;
  return new_id;
exception when unique_violation then
  raise exception using errcode='CM003', message='Already published or hidden';
end;
$$;

create function public.community_catch_list(p_before uuid default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform fishport_community.require_actor();
  return coalesce((select jsonb_agg(jsonb_build_object('id',r.id,'species',r.species,'weight',r.weight,'caption',r.caption) order by r.created_at desc,r.id desc)
    from (select p.id,p.species,p.weight,p.caption,p.created_at from fishport_community.posts p
          where p.state='published' and (p_before is null or (p.created_at,p.id) <
            (select c.created_at,c.id from fishport_community.posts c where c.id=p_before))
          order by p.created_at desc,p.id desc limit 20) r), '[]'::jsonb);
end;
$$;

create function public.community_catch_detail(p_post uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare actor uuid := fishport_community.require_actor(); admin boolean := coalesce(public.is_admin(),false);
begin
  return (select jsonb_build_object('id',p.id,'species',p.species,'weight',p.weight,'caption',p.caption,
      'photo',replace(encode(p.photo,'base64'),chr(10),''),
      'can_withdraw',p.owner_id=actor,'can_hide',admin,
      'can_report',p.owner_id<>actor and not exists(select 1 from fishport_community.reports r where r.post_id=p.id and r.reporter_id=actor),
      'reported_to_admin',admin and exists(select 1 from fishport_community.reports r where r.post_id=p.id))
    from fishport_community.posts p where p.id=p_post and p.state='published');
end;
$$;

create function public.community_catch_withdraw(p_post uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare actor uuid := fishport_community.require_actor();
begin
  update fishport_community.posts set state='withdrawn',photo=null,caption=null where id=p_post and owner_id=actor and state='published';
  if not found then raise exception using errcode='CM004', message='Not visible or not authorized'; end if;
end;
$$;

create function public.community_catch_report(p_post uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare actor uuid := fishport_community.require_actor();
begin
  perform 1 from fishport_community.posts p where p.id=p_post and p.owner_id<>actor and p.state='published' for share;
  if not found then raise exception using errcode='CM004', message='Not visible or not authorized'; end if;
  insert into fishport_community.reports(post_id,reporter_id) values(p_post,actor) on conflict do nothing;
end;
$$;

create function public.community_catch_hide(p_post uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform fishport_community.require_actor();
  if not coalesce(public.is_admin(),false) then raise exception using errcode='CM004', message='Not authorized'; end if;
  update fishport_community.posts set state='hidden',photo=null,caption=null where id=p_post and state='published';
  if not found then raise exception using errcode='CM004', message='Not visible or not authorized'; end if;
end;
$$;

revoke all on all functions in schema fishport_community from public, anon, authenticated;
revoke all on function public.community_catch_source(uuid,uuid), public.community_catch_publish(uuid,uuid,text,numeric,text,text,text)
  from public, anon, authenticated;
grant execute on function public.community_catch_source(uuid,uuid), public.community_catch_publish(uuid,uuid,text,numeric,text,text,text)
  to service_role;
revoke all on function public.community_catch_list(uuid), public.community_catch_detail(uuid), public.community_catch_withdraw(uuid),
  public.community_catch_report(uuid), public.community_catch_hide(uuid) from public, anon, authenticated;
grant execute on function public.community_catch_list(uuid), public.community_catch_detail(uuid), public.community_catch_withdraw(uuid),
  public.community_catch_report(uuid), public.community_catch_hide(uuid) to authenticated;
commit;
