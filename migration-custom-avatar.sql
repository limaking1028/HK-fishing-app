-- Apply only after approval, after the community round 2 and notifications migrations.
-- Verify bucket settings:
-- select public, file_size_limit, allowed_mime_types from storage.buckets where id = 'community-avatars';
-- Expected: true, 102400, {image/jpeg}.
-- select policyname, roles, cmd, qual, with_check from pg_policies
-- where schemaname = 'storage' and tablename = 'objects' and policyname like 'community_avatar_%';
-- Expected: four authenticated owner policies.
-- select pg_get_triggerdef(oid) from pg_trigger
-- where tgrelid = 'public.users'::regclass and tgname = 'community_enforce_builtin_avatar';
-- Expected: BEFORE INSERT OR UPDATE OF avatar. Behaviour: unchanged legacy values pass,
-- invalid inserts become fish, and a changed custom value must belong to the row owner.
begin;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('community-avatars', 'community-avatars', true, 102400, array['image/jpeg'])
on conflict (id) do update set public = excluded.public,
  file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists community_avatar_insert_own on storage.objects;
create policy community_avatar_insert_own on storage.objects for insert to authenticated
  with check (bucket_id = 'community-avatars' and name = (select auth.uid())::text || '/avatar.jpg');

drop policy if exists community_avatar_update_own on storage.objects;
create policy community_avatar_update_own on storage.objects for update to authenticated
  using (bucket_id = 'community-avatars' and name = (select auth.uid())::text || '/avatar.jpg')
  with check (bucket_id = 'community-avatars' and name = (select auth.uid())::text || '/avatar.jpg');

drop policy if exists community_avatar_delete_own on storage.objects;
create policy community_avatar_delete_own on storage.objects for delete to authenticated
  using (bucket_id = 'community-avatars' and name = (select auth.uid())::text || '/avatar.jpg');

drop policy if exists community_avatar_select_own on storage.objects;
create policy community_avatar_select_own on storage.objects for select to authenticated
  using (bucket_id = 'community-avatars' and name = (select auth.uid())::text || '/avatar.jpg');

create or replace function public.community_enforce_builtin_avatar()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.avatar is null or new.avatar not in ('builtin:fish','builtin:boat','builtin:rod','builtin:hook',
    'builtin:float','builtin:wave','builtin:lighthouse','builtin:crab') then
    if tg_op = 'INSERT' then
      new.avatar := 'builtin:fish';
    elsif new.avatar is distinct from old.avatar
      and (new.avatar is null or new.avatar !~ ('^custom:' || new.id::text || '/avatar[.]jpg[?]v=[0-9]{10,14}$')) then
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

commit;
