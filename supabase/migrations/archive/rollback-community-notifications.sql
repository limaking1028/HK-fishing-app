-- 只可由主人批准後套用。
-- 回退 migration-community-notifications.sql。
-- 唔好喺正式庫套用。
begin;

drop function if exists public.community_notification_count();
drop function if exists public.community_notifications();
drop function if exists public.community_notifications_read();
drop trigger if exists community_notify_post_like on public.community_likes;
drop trigger if exists community_notify_post_comment on public.community_comments;
drop function if exists public.community_notify_post_like();
drop function if exists public.community_notify_post_comment();
drop table if exists public.community_notifications;

commit;
