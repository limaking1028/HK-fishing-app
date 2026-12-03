-- 社群 v1 撤回。只可由主人批准後喺測試庫 qyijyrcbzalvqiautvjf 套用。
-- 正式庫 lucizjohiycxdynrkjus 要另一次批准。Codex 唔准執行。
-- 撤回會刪社群資料。先備份所需內容；如要移除封面，先下架故事並經 Storage API 刪檔。
begin;

drop policy if exists community_covers_admin_delete on storage.objects;
drop policy if exists community_covers_admin_upload on storage.objects;
drop policy if exists community_covers_admin_read on storage.objects;
drop policy if exists community_covers_published on storage.objects;
delete from storage.buckets b where b.id = 'community-story-covers'
  and not exists (select 1 from storage.objects o where o.bucket_id = b.id);

drop policy if exists community_realtime_receive on realtime.messages;
drop trigger if exists community_post_removed on public.community_posts;
drop function if exists public.community_post_removed();
drop function if exists public.community_visible_posts(uuid[]);
drop function if exists public.community_cover_published(text);
drop function if exists public.community_admin_unpublish(uuid);
drop function if exists public.community_admin_story_save(jsonb, uuid);
drop function if exists public.community_admin_page(integer);
drop function if exists public.community_moderate(text, text, uuid, text);
drop function if exists public.community_add_comment(text, uuid, text);
drop function if exists public.community_set_like(text, uuid, boolean);
drop function if exists public.community_publish(uuid, text);
drop function if exists public.community_shared_catches(uuid[]);
drop function if exists public.community_story(uuid);
drop function if exists public.community_story_list();
drop function if exists public.community_feed(timestamptz, uuid);
drop function if exists public.community_discussion(text, uuid);
drop function if exists public.community_comments_page(text, uuid, integer, boolean);
drop function if exists public.community_target_visible(text, uuid);
drop function if exists public.community_post_visible(public.community_posts);
drop function if exists public.community_account_visible(uuid);
drop function if exists public.community_check_text(text);
drop function if exists public.community_public_area(text, text);

drop table if exists public.community_reports;
drop table if exists public.community_likes;
drop table if exists public.community_comments;
drop table if exists public.community_stories;
drop table if exists public.community_posts;
commit;
