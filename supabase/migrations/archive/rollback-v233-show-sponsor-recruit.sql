-- 移除 draft-show-sponsor-recruit.sql 新增嘅 RPC 同 app_config 鍵。
-- 唔刪 admin_audit 歷史（若有 sponsor_recruit_on／off 記錄，保留）。
-- 正式庫 lucizjohiycxdynrkjus 要主人另一次批准，而家唔好跑。

begin;

drop function if exists public.admin_set_show_sponsor_recruit(boolean);
drop function if exists public.get_show_sponsor_recruit();
delete from public.app_config where key = 'show_sponsor_recruit';

notify pgrst, 'reload schema';

commit;
