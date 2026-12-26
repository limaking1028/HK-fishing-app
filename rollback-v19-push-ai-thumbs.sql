-- Rollback for migration-v19-push-ai-thumbs.sql
drop function if exists public.ai_fish_samples_admin_delete(uuid);
drop function if exists public.ai_fish_samples_submit(text, text[]);
drop function if exists public.ai_fish_samples_stats();
drop table if exists public.ai_fish_samples;
drop policy if exists "ai_fish_samples_upload_own" on storage.objects;
drop policy if exists "ai_fish_samples_delete_admin" on storage.objects;
