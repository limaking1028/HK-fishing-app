-- 只可由主人批准後套用。
-- 依賴 migration-community-post-round3.sql、migration-lb-like-notifications.sql、migration-v159-weight-proof-review.sql。
-- 1) 釣港圈文字上限 50 -> 100 字；管理員（public.is_admin()）免字數上限及最多 9 張相片
-- 2) community_feed / community_discussion / community_comments_page 回傳 is_admin 供前端區分官方名稱顏色
-- 3) 排行榜審核通過（lb_catch_approval）自動發送 App 內鈴鐺通知（kind = 'lb_approved'）
--    並自動發出一條「上榜喜報」釣港圈帖文（不顯示釣點、每條魚獲只出一次）
begin;

-- 1. 放寬資料表欄位上限（實際 100 字限制由 trigger / RPC 對非管理員執行）
alter table public.community_posts
  drop constraint if exists community_posts_caption_check;
alter table public.community_posts
  add constraint community_posts_caption_check
  check (char_length(caption) <= 4000);

alter table public.community_comments
  drop constraint if exists community_comments_body_check;
alter table public.community_comments
  add constraint community_comments_body_check
  check (char_length(body) <= 2000 and btrim(body) <> '');

create or replace function public.community_enforce_new_caption()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() and char_length(new.caption) > 100 then
    if tg_op = 'INSERT' then raise exception 'COMMUNITY_TOO_LONG'; end if;
    if new.caption is distinct from old.caption then raise exception 'COMMUNITY_TOO_LONG'; end if;
  end if;
  return new;
end;
$$;
revoke all on function public.community_enforce_new_caption() from public, anon, authenticated;

create or replace function public.community_check_text(p_text text)
returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if public.is_admin() then return; end if;
  if char_length(p_text) > 100 then raise exception 'COMMUNITY_TOO_LONG'; end if;
  if public.name_has_banned(p_text) then raise exception 'COMMUNITY_BANNED_TEXT'; end if;
end;
$$;

create or replace function public.community_check_text(p_text text, p_limit integer)
returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if public.is_admin() then return; end if;
  if char_length(p_text) > p_limit then raise exception 'COMMUNITY_TOO_LONG'; end if;
  if public.name_has_banned(p_text) then raise exception 'COMMUNITY_BANNED_TEXT'; end if;
end;
$$;

create or replace function public.community_publish_user_post(
  p_id uuid, p_category text, p_body text, p_photo_paths text[], p_catch uuid,
  p_area text, p_tags text[], p_only_me boolean
)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  v_me uuid := auth.uid();
  v_admin boolean := public.is_admin();
  v_photo_limit integer := case when v_admin then 9 else 4 end;
  v_body text := nullif(btrim(p_body, E' \n\r\t'), '');
  v_photos text[] := coalesce(p_photo_paths, '{}');
  v_tags text[] := coalesce(p_tags, '{}');
  v_catch public.catches%rowtype;
  v_category text;
begin
  if not public.community_account_visible(v_me) then raise exception 'COMMUNITY_UNAVAILABLE'; end if;
  if exists (select 1 from public.community_posts
    where id = p_id and user_id = v_me and category is not null and deleted_at is null) then return true; end if;
  if p_id is null or p_only_me is null or
    array_ndims(v_photos) > 1 or array_ndims(v_tags) > 1 or
    cardinality(v_photos) > v_photo_limit or cardinality(v_tags) not between 1 and 4 or
    (v_body is null and cardinality(v_photos) = 0) then
    raise exception 'COMMUNITY_UNAVAILABLE';
  end if;

  if not v_admin then
    perform public.community_check_text(v_body, 100);
  end if;

  if not (v_tags <@ array['魚獲分享','釣魚日常','釣魚交流','其他']::text[]) or
    (select count(distinct tag) from unnest(v_tags) tag) <> cardinality(v_tags) or
    (select count(distinct path) from unnest(v_photos) path) <> cardinality(v_photos) or
    exists (select 1 from unnest(v_photos) path
      where path !~ ('^' || v_me::text || '/' || p_id::text || '_[0-9a-f-]{36}[.]jpg$')
        or not exists (select 1 from storage.objects o where o.bucket_id = 'community-post-photos'
          and o.name = path and o.owner_id = v_me::text)) then
    raise exception 'COMMUNITY_UNAVAILABLE';
  end if;

  if p_catch is not null then
    select * into v_catch from public.catches
    where id = p_catch and user_id = v_me and not is_test and not admin_excluded;
    if not found then raise exception 'COMMUNITY_CATCH_UNAVAILABLE'; end if;
  end if;

  select tag into v_category
  from unnest(v_tags) with ordinality as tags(tag, tag_order)
  where tag in ('魚獲分享','釣魚日常','釣魚交流')
  order by tag_order
  limit 1;

  insert into public.community_posts
    (id, user_id, category, caption, photo_paths, species, weight_kg, length_cm, public_area, tags, only_me)
  values (p_id, v_me, coalesce(v_category, '釣魚日常'), v_body, v_photos, v_catch.species,
    coalesce(v_catch.weight_kg, round(v_catch.weight::numeric * 0.60479, 3)),
    nullif(v_catch.length, 0), null, v_tags, p_only_me)
  on conflict (id) do nothing;
  if not exists (select 1 from public.community_posts
    where id = p_id and user_id = v_me and category is not null and deleted_at is null) then
    raise exception 'COMMUNITY_UNAVAILABLE';
  end if;
  return true;
end;
$$;
revoke all on function public.community_publish_user_post(uuid, text, text, text[], uuid, text, text[], boolean)
  from public, anon, authenticated;
grant execute on function public.community_publish_user_post(uuid, text, text, text[], uuid, text, text[], boolean)
  to authenticated;

-- 2. 回傳 is_admin 供前端區分釣港管理員名稱顏色
create or replace function public.community_discussion(p_kind text, p_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'likes', (select count(*) from public.community_likes l
      where (case p_kind when 'post' then l.post_id else l.story_id end) = p_id
        and public.community_account_visible(l.user_id)),
    'liked', exists (select 1 from public.community_likes l where l.user_id = auth.uid()
      and (case p_kind when 'post' then l.post_id else l.story_id end) = p_id),
    'comment_count', (select count(*) from public.community_comments c
      where (case p_kind when 'post' then c.post_id else c.story_id end) = p_id
        and c.deleted_at is null and public.community_account_visible(c.user_id)),
    'comments', coalesce((select jsonb_agg(details order by created_at desc, id desc) from (
      select c.created_at, c.id, jsonb_build_object('id', c.id, 'body', c.body, 'created_at', c.created_at,
        'name', coalesce(u.display_name, '釣友'), 'mine', c.user_id = auth.uid(),
        'is_admin', exists (select 1 from public.admins a where a.user_id = c.user_id),
        'can_delete', c.user_id = auth.uid() or public.is_admin()) details
      from public.community_comments c left join public.users u on u.id = c.user_id
      where (case p_kind when 'post' then c.post_id else c.story_id end) = p_id
        and c.deleted_at is null and public.community_account_visible(c.user_id)
      order by c.created_at desc, c.id desc limit 2
    ) latest), '[]'::jsonb)
  ) where public.community_target_visible(p_kind, p_id);
$$;

create or replace function public.community_comments_page(p_kind text, p_id uuid, p_offset integer default 0, p_admin boolean default false)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(row_data order by created_at desc, id desc), '[]'::jsonb)
  from (
    select c.id, c.created_at, jsonb_build_object('id', c.id, 'body', c.body, 'created_at', c.created_at,
      'name', coalesce(u.display_name, '釣友'), 'mine', c.user_id = auth.uid(),
      'is_admin', exists (select 1 from public.admins a where a.user_id = c.user_id),
      'can_delete', c.user_id = auth.uid() or public.is_admin()) row_data
    from public.community_comments c left join public.users u on u.id = c.user_id
    where ((p_kind = 'post' and c.post_id = p_id) or (p_kind = 'story' and c.story_id = p_id))
      and c.deleted_at is null
      and case when p_admin then public.is_admin()
        and not exists (select 1 from public.community_posts p
          where p_kind = 'post' and p.id = p_id and p.only_me and p.user_id <> auth.uid())
               else public.community_target_visible(p_kind, p_id) and public.community_account_visible(c.user_id) end
    order by c.created_at desc, c.id desc
    offset greatest(p_offset, 0) limit 30
  ) page;
$$;

create or replace function public.community_feed(p_before timestamptz, p_before_id uuid, p_mine boolean)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(row_data order by created_at desc, id desc), '[]'::jsonb)
  from (
    select p.created_at, p.id, jsonb_build_object(
      'id', p.id, 'species', p.species, 'weight_kg', p.weight_kg, 'public_area', p.public_area,
      'caption', p.caption, 'photo_url', p.photo_url, 'created_at', p.created_at,
      'category', p.category, 'length_cm', p.length_cm, 'photo_paths', p.photo_paths,
      'tags', p.tags, 'only_me', p.only_me,
      'name', coalesce(u.display_name, '釣友'), 'avatar', u.avatar, 'founder_no', f.no,
      'is_admin', exists (select 1 from public.admins a where a.user_id = p.user_id),
      'mine', p.user_id = auth.uid(), 'discussion', public.community_discussion('post', p.id)
    ) row_data
    from public.community_posts p
    left join public.users u on u.id = p.user_id
    left join public.founders f on f.user_id = p.user_id
    where p.deleted_at is null and public.community_post_visible(p)
      and case when p_mine then p.user_id = auth.uid() else not p.only_me end
      and (p_before is null or (p.created_at, p.id) < (p_before, p_before_id))
    order by p.created_at desc, p.id desc limit 20
  ) page;
$$;

-- 3. 排行榜審核通過：App 內鈴鐺通知（lb_approved）＋ 釣港圈自動「上榜喜報」帖文
alter table public.community_notifications
  add column if not exists lb_meta text;

alter table public.community_notifications
  drop constraint if exists community_notifications_kind_check;
alter table public.community_notifications
  add constraint community_notifications_kind_check
  check (kind in ('like', 'comment', 'lb_like', 'lb_approved'));

alter table public.community_notifications
  drop constraint if exists community_notifications_check;
alter table public.community_notifications
  add constraint community_notifications_check
  check (
    (kind = 'comment' and post_id is not null and comment_id is not null)
    or (kind = 'like' and post_id is not null and comment_id is null)
    or (kind = 'lb_like' and post_id is null and comment_id is null and lb_board in ('biggest', 'quantity', 'species') and lb_target is not null)
    or (kind = 'lb_approved' and post_id is null and comment_id is null and lb_target is not null)
  );

create unique index if not exists community_notifications_lb_approved_once
  on public.community_notifications (user_id, lb_target) where kind = 'lb_approved';

create or replace function public.community_on_lb_approved()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_catch public.catches%rowtype;
  v_kg numeric;
  v_kg_txt text;
  v_meta text;
  v_caption text;
begin
  select * into v_catch
  from public.catches c
  where c.id = new.catch_id and not c.is_test and not c.admin_excluded;
  if not found or v_catch.user_id is null then return new; end if;

  v_kg := coalesce(new.weight_kg, v_catch.weight_kg, round(v_catch.weight::numeric * 0.60479, 3));
  v_kg_txt := case when v_kg is not null and v_kg > 0 then to_char(v_kg, 'FM999990.##') || ' 公斤' else '' end;
  v_meta := trim(concat_ws(' · ', nullif(v_catch.species, ''), nullif(v_kg_txt, '')));

  -- A) 發送 App 內鈴鐺通知
  insert into public.community_notifications (user_id, actor_id, kind, lb_board, lb_target, lb_meta)
  values (v_catch.user_id, coalesce(new.approved_by, v_catch.user_id), 'lb_approved', 'biggest', new.catch_id, nullif(v_meta, ''))
  on conflict do nothing;

  -- B) 自動發釣港圈「上榜喜報」帖文（不顯示釣點、每條魚獲最多出一次）
  if public.community_account_visible(v_catch.user_id)
     and not exists (select 1 from public.community_posts p where p.catch_id = v_catch.id and p.deleted_at is null) then
    v_caption := '🏆 通過排行榜審核！釣獲 ' || coalesce(nullif(v_kg_txt, '') || ' ', '') || coalesce(nullif(v_catch.species, ''), '大魚');
    insert into public.community_posts
      (catch_id, user_id, category, caption, photo_url, species, weight_kg, length_cm, public_area, tags, only_me)
    values (
      v_catch.id,
      v_catch.user_id,
      '魚獲分享',
      left(v_caption, 100),
      v_catch.photo_url,
      v_catch.species,
      v_kg,
      nullif(v_catch.length, 0),
      null,
      array['魚獲分享', '上榜喜報'],
      false
    )
    on conflict do nothing;
  end if;

  return new;
end;
$$;
revoke execute on function public.community_on_lb_approved() from public, anon, authenticated;

drop trigger if exists community_on_lb_approved on public.lb_catch_approval;
create trigger community_on_lb_approved after insert on public.lb_catch_approval
  for each row execute function public.community_on_lb_approved();

create or replace function public.community_notification_count()
returns integer language sql stable security definer set search_path = '' as $$
  select count(*)::integer
  from public.community_notifications n
  left join public.community_posts p on p.id = n.post_id
  left join public.community_comments c on c.id = n.comment_id
  where n.user_id = auth.uid() and n.read_at is null
    and (
      n.kind = 'lb_approved'
      or (
        public.community_account_visible(n.actor_id)
        and (
          n.kind = 'lb_like'
          or (
            p.id is not null and p.deleted_at is null and public.community_post_visible(p)
            and (n.kind = 'like' or (c.id is not null and c.deleted_at is null))
          )
        )
      )
    );
$$;

create or replace function public.community_notifications()
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(to_jsonb(item) order by item.created_at desc, item.id desc), '[]'::jsonb)
  from (
    select n.id, n.kind, n.post_id, n.lb_board, n.lb_target, n.lb_meta,
      coalesce(u.display_name, '釣友') as actor_name,
      c.body, n.created_at, (n.read_at is not null) as "read"
    from public.community_notifications n
    left join public.community_posts p on p.id = n.post_id
    left join public.community_comments c on c.id = n.comment_id
    left join public.users u on u.id = n.actor_id
    where n.user_id = auth.uid()
      and (
        n.kind = 'lb_approved'
        or (
          public.community_account_visible(n.actor_id)
          and (
            n.kind = 'lb_like'
            or (
              p.id is not null and p.deleted_at is null and public.community_post_visible(p)
              and (n.kind = 'like' or (c.id is not null and c.deleted_at is null))
            )
          )
        )
      )
    order by n.created_at desc, n.id desc
    limit 50
  ) item;
$$;

revoke all on function public.community_notification_count(), public.community_notifications() from public, anon, authenticated;
grant execute on function public.community_notification_count(), public.community_notifications() to authenticated;

commit;
