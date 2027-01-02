-- Rollback v239: 移除全港釣況脈搏 RPC
drop function if exists public.hk_fishing_pulse();
