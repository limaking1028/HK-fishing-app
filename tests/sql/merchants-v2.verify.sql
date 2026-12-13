-- 套用 v2 後，用 SQL Editor 執行。v1 verify 繼續驗證各角色嘅 RLS、grants 同 Storage。

begin read only;

do $$
declare
  expected record;
begin
  for expected in select * from (values
    ('facebook_url', 'text'), ('instagram_url', 'text'), ('price_from', 'integer'),
    ('departure_pier', 'text'), ('trip_types', 'text[]'), ('capacity', 'integer'),
    ('specialties', 'text[]'), ('updated_at', 'timestamp with time zone')
  ) as cols(name, data_type) loop
    if not exists (
      select from pg_attribute
       where attrelid = 'public.merchants'::regclass and attname = expected.name
         and not attisdropped and atttypid = expected.data_type::regtype
         and attnotnull = (expected.name = 'updated_at')
    ) then
      raise exception 'unexpected or missing merchants column: %', expected.name;
    end if;
    if not has_column_privilege('anon', 'public.merchants', expected.name, 'select')
      or not has_column_privilege('authenticated', 'public.merchants', expected.name, 'select')
      or has_column_privilege('anon', 'public.merchants', expected.name, 'insert, update') then
      raise exception 'unexpected merchants column grants: %', expected.name;
    end if;
  end loop;

  if (select count(*) from pg_constraint where conrelid = 'public.merchants'::regclass
      and contype = 'c' and convalidated and conname in ('merchants_facebook_url_check',
        'merchants_instagram_url_check', 'merchants_price_from_check', 'merchants_capacity_check')) <> 4 then
    raise exception 'missing merchants v2 validation constraints';
  end if;

  if not exists (
    select from pg_trigger where tgrelid = 'public.merchants'::regclass
      and tgname = 'merchants_updated_at' and tgenabled in ('O', 'A')
      and tgfoid = 'public.merchants_touch_updated_at()'::regprocedure
  ) then
    raise exception 'missing merchants updated_at trigger';
  end if;
end;
$$;

set local role anon;
select facebook_url, instagram_url, price_from, departure_pier, trip_types, capacity,
  specialties, updated_at from public.merchants limit 0;

rollback;
