-- 移除 draft-lb-my-approved-catch-ids.sql 新增嘅 RPC。

begin;
drop function if exists public.lb_my_approved_catch_ids();
commit;
