-- ============================================================
-- migration-v234-species-limits-sync.sql
--
-- 1. 補齊先前已於百科 FISH_SPECIES 出現但漏入 public.species_limits 的 5 種魚：
--    黑點土鯆、黑點多紀魨、石崇、老虎魚、石頭魚
-- 2. 加入新一批 11 種香港常見魚種：
--    奄釘、烏絲斑、黃釘、老虎斑、東星斑、老鼠斑、絲鱲、池魚、青鱗、大眼雞、鶴針
-- 3. 同步後 public.species_limits 與前端 FISH_SPECIES / lib/leaderboard.js 均為 61 種魚。
--
-- 執行方式：於 Supabase SQL Editor 貼上執行（冪等，可重複執行）。
-- 還原方式：執行 rollback-v234-species-limits-sync.sql。
-- ============================================================

insert into public.species_limits (species, max_kg) values
  -- 先前漏掉的 5 種魚
  ('黑點土鯆', 59),
  ('黑點多紀魨', 2),
  ('石崇', 2),
  ('老虎魚', 0.5),
  ('石頭魚', 3),
  -- 新一批 11 種魚
  ('奄釘', 5),
  ('烏絲斑', 2),
  ('黃釘', 5),
  ('老虎斑', 25),
  ('東星斑', 15),
  ('老鼠斑', 10),
  ('絲鱲', 5),
  ('池魚', 1.5),
  ('青鱗', 0.5),
  ('大眼雞', 3),
  ('鶴針', 5)
on conflict (species) do update set max_kg = excluded.max_kg;
