-- 測試庫 qyijyrcbzalvqiautvjf 用。公開讀取／管理員開關「冲贊助時顯示招募贊助商」。
-- 正式庫 lucizjohiycxdynrkjus 要主人另一次批准，而家唔好跑。
-- 可重複執行。加法：新 app_config 鍵（預設 true，保持而家行為）＋兩個 RPC。
-- 唔改 get_leaderboard_sponsor（正式站 v225 仍然靠佢回傳 null 先顯示招募卡；加欄入去會破壞舊客戶端）。
-- 唔改 app_config 結構／RLS／policy（表保持 RLS on、無 policy、anon／authenticated 冇表權限）。
-- admin_set 若資料庫已有 public.admin_log(text,text,text,jsonb) 就寫 audit（sponsor_recruit_on／off）；測試庫而家未必有呢個函數，唔會因此失敗。

begin;

insert into public.app_config (key, value)
values ('show_sponsor_recruit', 'true'::jsonb)
on conflict (key) do nothing;

create or replace function public.get_show_sponsor_recruit()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (
      select value = 'true'::jsonb
        from public.app_config
       where key = 'show_sponsor_recruit'
         and jsonb_typeof(value) = 'boolean'
    ),
    true
  );
$$;

create or replace function public.admin_set_show_sponsor_recruit(p_show boolean)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  show boolean;
begin
  if public.is_admin() is not true then
    raise exception 'forbidden';
  end if;
  if p_show is null then
    raise exception 'show_required';
  end if;
  show := p_show;

  insert into public.app_config (key, value)
  values ('show_sponsor_recruit', to_jsonb(show))
  on conflict (key) do update set value = excluded.value;

  if to_regprocedure('public.admin_log(text, text, text, jsonb)') is not null then
    perform public.admin_log(
      case when show then 'sponsor_recruit_on' else 'sponsor_recruit_off' end,
      'config',
      'show_sponsor_recruit',
      jsonb_build_object('show', show)
    );
  end if;

  return show;
end;
$$;

revoke all on function public.get_show_sponsor_recruit() from public;
grant execute on function public.get_show_sponsor_recruit() to anon, authenticated;

revoke all on function public.admin_set_show_sponsor_recruit(boolean) from public, anon;
grant execute on function public.admin_set_show_sponsor_recruit(boolean) to authenticated;

notify pgrst, 'reload schema';

commit;
