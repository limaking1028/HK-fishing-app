begin;

-- Historical rows retain NULL until the next real usage report.
alter table public.app_usage add column if not exists last_report_at timestamptz;
create index if not exists app_usage_last_report_idx
  on public.app_usage (last_report_at desc) where last_report_at is not null;

create or replace function public.stamp_app_usage_report()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.last_report_at := statement_timestamp();
  return new;
end;
$$;
revoke all on function public.stamp_app_usage_report() from public, anon, authenticated;
drop trigger if exists app_usage_report_timestamp on public.app_usage;
create trigger app_usage_report_timestamp
before insert or update of seconds on public.app_usage
for each row execute function public.stamp_app_usage_report();

-- One verified cumulative snapshot per store. Writes are server-side only.
create table if not exists public.admin_store_download_totals (
  platform text primary key check (platform in ('apple', 'google')),
  first_time_total bigint not null check (first_time_total >= 0),
  through_day date not null,
  imported_at timestamptz not null default now()
);
alter table public.admin_store_download_totals enable row level security;
revoke all on public.admin_store_download_totals from public, anon, authenticated;
grant select, insert, update on public.admin_store_download_totals to service_role;

create or replace function public.admin_dashboard_v2()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  today date := (now() at time zone 'Asia/Hong_Kong')::date;
  start_today timestamptz := today::timestamp at time zone 'Asia/Hong_Kong';
  tracking_since date;
begin
  if not coalesce(public.is_admin(), false) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  select min(day) into tracking_since from public.app_usage;
  return jsonb_build_object(
    'day', today,
    'as_of', now(),
    'online', (select count(distinct u.user_id) from public.app_usage u
      join auth.users a on a.id = u.user_id
      where u.last_report_at >= now() - interval '2 minutes'
        and not exists (select 1 from public.founders_excluded x where x.user_id = u.user_id)),
    'daily', (
      select jsonb_agg(jsonb_build_object('d', d.day, 'u',
        case when d.day >= tracking_since then coalesce(a.n, 0) end) order by d.day)
      from (select today - i as day from generate_series(0, 29) i) d
      left join (
        select u.day, count(distinct u.user_id) n from public.app_usage u
        join auth.users a on a.id = u.user_id
        where u.day between today - 29 and today
          and not exists (select 1 from public.founders_excluded x where x.user_id = u.user_id)
        group by u.day
      ) a on a.day = d.day
    ),
    'reviews', jsonb_build_object(
      'weight', (select count(*) from public.lb_pending_ids()),
      'species', (select count(*) from public.lb_species_pending()),
      'bulk', (select count(*) from public.lb_review_queue)
    ),
    'feedback', (select count(*) from public.feedback where status = 'new'),
    'reports', (select count(*) from public.content_reports where status = 'open'),
    'community_reports', (select count(*) from public.community_reports where status = 'open'),
    'posts', (select count(*) from public.community_posts where deleted_at is null and created_at >= start_today),
    'registrations', (select count(*) from auth.users a where a.created_at >= start_today
      and not exists (select 1 from public.founders_excluded x where x.user_id = a.id)),
    'stores', (select coalesce(jsonb_object_agg(platform,
      jsonb_build_object('total', first_time_total, 'day', through_day)), '{}'::jsonb)
      from public.admin_store_download_totals)
  );
end;
$$;
revoke all on function public.admin_dashboard_v2() from public, anon, authenticated;
grant execute on function public.admin_dashboard_v2() to authenticated;

commit;
