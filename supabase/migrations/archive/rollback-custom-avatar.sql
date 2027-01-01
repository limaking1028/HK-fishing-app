-- Apply only after approval and after migration-custom-avatar.sql if rolling back.
-- Before rollback, optionally reset custom avatars after explicit approval:
-- update public.users set avatar = 'builtin:fish' where left(avatar, 7) = 'custom:';
-- Verify the restored trigger function and that no round 8 policies remain:
-- select pg_get_functiondef('public.community_enforce_builtin_avatar()'::regprocedure);
-- select policyname from pg_policies where schemaname = 'storage'
-- and tablename = 'objects' and policyname like 'community_avatar_%';
begin;

create or replace function public.community_enforce_builtin_avatar()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.avatar is null or new.avatar not in ('builtin:fish','builtin:boat','builtin:rod','builtin:hook',
    'builtin:float','builtin:wave','builtin:lighthouse','builtin:crab') then
    if tg_op = 'INSERT' then
      new.avatar := 'builtin:fish';
    elsif new.avatar is distinct from old.avatar then
      raise exception 'COMMUNITY_BAD_AVATAR';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.community_enforce_builtin_avatar() from public, anon, authenticated;
drop trigger if exists community_enforce_builtin_avatar on public.users;
create trigger community_enforce_builtin_avatar
  before insert or update of avatar on public.users
  for each row execute function public.community_enforce_builtin_avatar();

drop policy if exists community_avatar_insert_own on storage.objects;
drop policy if exists community_avatar_update_own on storage.objects;
drop policy if exists community_avatar_delete_own on storage.objects;
drop policy if exists community_avatar_select_own on storage.objects;

-- Remove the bucket only when it holds no objects; otherwise keep it and delete the files first.
delete from storage.buckets b where b.id = 'community-avatars'
  and not exists (select 1 from storage.objects o where o.bucket_id = b.id);

commit;
