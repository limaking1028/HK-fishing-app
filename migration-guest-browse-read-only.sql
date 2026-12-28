-- 釣港 PR #3：開放訪客（anon）唯讀瀏覽釣港圈動態／故事與排行榜
-- 安全性原則：
--   1. 只開放公開內容嘅讀取（SELECT / 唯讀 RPC），唔開放任何寫入、留言、讚好、檢舉、封鎖或管理員功能。
--   2. 私人「只限自己（only_me）」動態與相片、被封禁／排除帳戶內容，一律對訪客完全隱藏。
--   3. 拼船大廳（carpool_list / carpool_detail / carpool_verified_boats / carpool_get_regions）、
--      漁具店船家（merchants / merchant_ads）、AI 統計（ai_fish_samples_stats）及排行榜贊助設定本身已開放 anon 唯讀。
--   4. 本腳本可重複執行（idempotent）。

begin;

-- 1. 帳戶可見性：允許訪客（auth.uid() is null）檢查公開作者是否正常（仍嚴格過濾已封禁／排除用戶；登入用戶照舊過濾封鎖名單）
create or replace function public.community_account_visible(p_user uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select p_user is not null
    and not public.is_banned(p_user)
    and not exists (select 1 from public.founders_excluded e where e.user_id = p_user)
    and (auth.uid() is null or not exists (select 1 from public.user_blocks b
      where (b.blocker_id = auth.uid() and b.blocked_id = p_user)
         or (b.blocker_id = p_user and b.blocked_id = auth.uid())));
$$;

-- 2. 目標內容可見性：已發佈故事開放訪客讀取；動態經 community_post_visible 嚴格排除 only_me 與已刪除內容
create or replace function public.community_target_visible(p_kind text, p_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select case p_kind
    when 'post' then exists (select 1 from public.community_posts p where p.id = p_id and public.community_post_visible(p))
    when 'story' then exists (select 1 from public.community_stories s where s.id = p_id and s.is_published)
    else false
  end;
$$;

-- 3. 故事列表：移除 auth.uid() is not null 限制，保留 issue_no 與 is_published 過濾
create or replace function public.community_story_list()
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', s.id, 'title', s.title, 'category', s.category, 'cover_path', s.cover_path, 'author_nickname', s.author_nickname,
    'published_at', s.published_at, 'is_featured', s.is_featured, 'issue_no', s.issue_no
  ) order by s.is_featured desc, s.published_at desc, s.id), '[]'::jsonb)
  from public.community_stories s where s.is_published;
$$;

-- 4. 釣港圈公告與置頂／精選：開放訪客讀取公開精選（仍嚴格排除 only_me）
create or replace function public.community_operations()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'announcement', (select body from admin_center_private.community_announcement where singleton),
    'highlights', (select coalesce(jsonb_agg(to_jsonb(x) order by x.kind = 'pinned' desc, x.highlighted_at desc, x.id desc), '[]'::jsonb) from (
      select p.id, p.caption, p.species, p.public_area, p.created_at, p.photo_url, p.photo_paths, p.category, p.tags, p.weight_kg,
        p.length_cm, coalesce(u.display_name, '釣友') name, u.avatar, f.no founder_no,
        coalesce(p.user_id = auth.uid(), false) mine,
        public.community_discussion('post', p.id) discussion, h.kind, h.created_at highlighted_at
      from admin_center_private.community_highlights h
      join public.community_posts p on p.id = h.post_id
      left join public.users u on u.id = p.user_id
      left join public.founders f on f.user_id = p.user_id
      where not p.only_me and public.community_post_visible(p)
      order by h.kind = 'pinned' desc, h.created_at desc, p.id desc limit 3
    ) x)
  );
$$;

-- 5. 釣港圈貼文相片讀取權限：訪客只可讀取公開（not only_me）且正常可見貼文嘅相片
create or replace function public.community_post_photo_readable(p_path text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.community_posts p
    where p.deleted_at is null and p.category is not null
      and p.photo_paths @> array[p_path]
      and (
        (auth.uid() is null and not p.only_me and public.community_post_visible(p))
        or (auth.uid() is not null and (
          (public.community_account_visible(auth.uid()) and public.community_post_visible(p))
          or (not p.only_me and public.is_admin())
        ))
      )
  );
$$;

drop policy if exists community_post_photos_read on storage.objects;
create policy community_post_photos_read on storage.objects
  for select to anon, authenticated
  using (bucket_id = 'community-post-photos' and public.community_post_photo_readable(name));

-- 6. 開放唯讀 RPC 執行權限予 anon（寫入、留言、讚好、檢舉、封鎖、個人排名等保持 authenticated 專用）
grant execute on function public.community_feed(timestamptz, uuid, boolean) to anon, authenticated;
grant execute on function public.community_feed(timestamptz, uuid) to anon, authenticated;
grant execute on function public.community_discussion(text, uuid) to anon, authenticated;
grant execute on function public.community_comments_page(text, uuid, integer, boolean) to anon, authenticated;
grant execute on function public.community_story_list() to anon, authenticated;
grant execute on function public.community_story(uuid) to anon, authenticated;
grant execute on function public.community_operations() to anon, authenticated;
grant execute on function public.community_visible_posts(uuid[]) to anon, authenticated;
grant execute on function public.community_post_photo_readable(text) to anon, authenticated;

grant execute on function public.lb_biggest(text, date) to anon, authenticated;
grant execute on function public.lb_stats(text, text, date) to anon, authenticated;

do $$
begin
  if to_regprocedure('public.lb_founder_nos(uuid[])') is not null then
    execute 'grant execute on function public.lb_founder_nos(uuid[]) to anon, authenticated';
  end if;
end $$;

commit;
