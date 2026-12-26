-- 測試庫 qyijyrcbzalvqiautvjf 用。拼船地區清單動態管理（app_config + 公開讀取 RPC + 管理員更新 RPC）。
-- 正式庫 lucizjohiycxdynrkjus 待正式發版批准後執行。
-- 可重複執行（冪等），唔改 app_config 表結構與 RLS。

begin;

insert into public.app_config (key, value)
values ('carpool_regions', '["西貢","流浮山","大埔","離島"]'::jsonb)
on conflict (key) do nothing;

create or replace function public.carpool_get_regions()
returns text[]
language sql
stable
security definer
set search_path = public
as $$
  with raw_cfg as (
    select value
      from public.app_config
     where key = 'carpool_regions'
       and jsonb_typeof(value) = 'array'
  ),
  parsed as (
    select array_agg(cleaned order by ord) as regions
      from (
        select btrim(elem) as cleaned, ord
          from raw_cfg,
               jsonb_array_elements_text(raw_cfg.value) with ordinality as t(elem, ord)
         where btrim(elem) <> ''
           and btrim(elem) <> '其他'
      ) s
  )
  select case
    when coalesce(array_length((select regions from parsed), 1), 0) > 0
      then (select regions from parsed)
    else array['西貢', '流浮山', '大埔', '離島']::text[]
  end;
$$;

create or replace function public.admin_set_carpool_regions(p_regions text[])
returns text[]
language plpgsql
security definer
set search_path = public
as $$
declare
  v_clean text[] := array[]::text[];
  v_item text;
  v_raw text;
begin
  if public.is_admin() is not true then
    raise exception 'forbidden';
  end if;

  if p_regions is null then
    raise exception 'regions_required';
  end if;

  foreach v_raw in array p_regions loop
    v_item := left(btrim(coalesce(v_raw, '')), 20);
    if v_item <> '' and v_item <> '其他' and not (v_item = any(v_clean)) then
      v_clean := array_append(v_clean, v_item);
    end if;
  end loop;

  if coalesce(array_length(v_clean, 1), 0) < 1 then
    raise exception 'regions_empty';
  end if;

  if array_length(v_clean, 1) > 24 then
    raise exception 'regions_too_many';
  end if;

  insert into public.app_config (key, value)
  values ('carpool_regions', to_jsonb(v_clean))
  on conflict (key) do update set value = excluded.value;

  if to_regprocedure('public.admin_log(text, text, text, jsonb)') is not null then
    perform public.admin_log(
      'carpool_regions_update',
      'config',
      'carpool_regions',
      jsonb_build_object('regions', v_clean)
    );
  end if;

  return v_clean;
end;
$$;

revoke all on function public.carpool_get_regions() from public;
grant execute on function public.carpool_get_regions() to anon, authenticated;

revoke all on function public.admin_set_carpool_regions(text[]) from public, anon;
grant execute on function public.admin_set_carpool_regions(text[]) to authenticated;

notify pgrst, 'reload schema';

commit;
