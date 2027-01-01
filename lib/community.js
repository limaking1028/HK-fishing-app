(function () {
  'use strict';

  const categories = ['難忘魚獲', '出海經歷', '新手成長', '釣魚心得'];
  const STORY_CATEGORY_MIN = 10;
  const tabs = { feed: '動態', stories: '故事', leaderboard: '排行', carpool: '拼船' };
  const coverBucket = 'community-story-covers';
  const textLimit = 100;
  const textCounter = `<span class="com-count">0/${textLimit}</span>`;
  const isAdminUser = () => typeof state !== 'undefined' && state.isAdmin === true;
  const activePhotoLimit = () => isAdminUser() ? 9 : 4;
  const composing = new WeakSet();
  const lastLimitToast = new WeakMap();
  const reasons = { spam: '垃圾訊息', offensive: '冒犯內容', fake: '虛假內容', photo: '不當相片', other: '其他' };
  const errors = {
    COMMUNITY_BANNED_TEXT: '文字含有唔適合公開嘅用語，請改一改再試。',
    COMMUNITY_TOO_LONG: '最多可以寫 100 字。',
    COMMUNITY_EMPTY_COMMENT: '請先寫低留言。',
    COMMUNITY_CATCH_UNAVAILABLE: '呢條魚獲暫時未可以分享到釣港圈。',
    COMMUNITY_UNAVAILABLE: '呢項內容暫時未能使用。',
    COMMUNITY_REPORT_LIMIT: '今日檢舉次數已達上限。',
    COMMUNITY_COVER_MISSING: '請先上載封面相。',
    COMMUNITY_BAD_QA: '每組訪問都要填問題同答案。'
  };
  const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[char]);
  const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
  const formatDate = value => new Date(value).toLocaleDateString('zh-HK', { timeZone: 'Asia/Hong_Kong' });

  let tab;
  let storyId;
  let category = '';
  let screen;
  let catchPhoto;
  let sharedUser;
  const shared = new Map();
  const pendingShares = new Map();

  async function rpc(db, name, args = {}) {
    const { data, error } = await db.rpc('community_' + name, args);
    if (error) throw error;
    return data;
  }

  function errorMessage(error, fallback) {
    return errors[error?.message] || fallback;
  }

  const avatars = {
    'builtin:fish': '魚',
    'builtin:boat': '船',
    'builtin:rod': '釣竿',
    'builtin:hook': '魚鈎',
    'builtin:float': '浮標'
  };
  const avatarBucket = 'community-avatars';
  const customAvatar = /^custom:([0-9a-f-]{36}\/avatar\.jpg)\?v=([0-9]{10,14})$/;
  const builtinAvatarUrl = name => `assets/avatars/${name}.webp?v=community-round8`;
  const fishAvatarUrl = builtinAvatarUrl('fish');

  function avatarHtml(value) {
    const custom = customAvatar.exec(value);
    const publicUrl = custom && typeof sb !== 'undefined' && sb?.storage
      ? sb.storage.from(avatarBucket).getPublicUrl(custom[1])?.data?.publicUrl : '';
    const src = publicUrl ? publicUrl + '?v=' + custom[2]
      : Object.hasOwn(avatars, value) ? builtinAvatarUrl(value.slice(8)) : fishAvatarUrl;
    return `<span class="com-avatar" aria-hidden="true"><img src="${esc(src)}" alt=""
      width="100%" height="100%" draggable="false" loading="lazy" decoding="async" referrerpolicy="no-referrer"
      onerror="if (this.getAttribute('src') === '${fishAvatarUrl}') this.remove(); else this.src = '${fishAvatarUrl}';"></span>`;
  }

  function avatarChoices(value) {
    const custom = customAvatar.test(value);
    return Object.entries(avatars).map(([code, label]) =>
      `<button type="button" class="btn btn-outline" value="${code}" aria-pressed="${value === code}"
        onclick="saveBuiltinAvatar(this)">${avatarHtml(code)}${label}</button>`).join('') +
      `<button type="button" class="btn btn-outline" value="custom" aria-pressed="${custom}"
        onclick="chooseCustomAvatar()">${custom ? avatarHtml(value) : '<span class="com-avatar" aria-hidden="true">＋</span>'}自訂</button>`;
  }

  function updateAvatar() {
    const entry = document.querySelector('#view-community .com-compose-entry .com-avatar');
    if (entry) entry.outerHTML = avatarHtml(state.user?.avatar);
    if (screen?.user === state.user?.id && screen?.tab === 'feed') {
      for (const el of screen.body.querySelectorAll('[data-own-avatar]')) el.innerHTML = avatarHtml(state.user.avatar);
    }
  }

  function picture(url, alt, klass, loading = 'lazy', priority = '') {
    if (!url) return '';
    if (!/^https:\/\//i.test(url) && !/^\/(?!\/)/.test(url)) return '';
    const fp = priority ? ` fetchpriority="${esc(priority)}"` : '';
    return `<img class="${klass} user-photo" ${klass === 'com-admin-photo' ? 'width="128"' : ''} src="${esc(url)}" alt="${esc(alt)}" loading="${loading}" decoding="async"${fp}>`;
  }

  function weightText(kg) {
    return kg == null ? '未填重量' : window.weightLib.format(kg, 'jin').text;
  }

  function catchDetails(item) {
    return [item.species, weightText(item.weight_kg), item.public_area].map(esc).join(' · ');
  }

  function relativeTime(value) {
    const mins = Math.max(0, Math.floor((Date.now() - Date.parse(value)) / 60000));
    if (mins < 1) return '剛剛';
    if (mins < 60) return mins + ' 分鐘前';
    if (mins < 1440) return Math.floor(mins / 60) + ' 小時前';
    return Math.floor(mins / 1440) + ' 日前';
  }

  function releaseFeed() {
    if (screen?.channel) sb?.removeChannel(screen.channel);
  }

  function navigate(next, targetPhoto) {
    shared.clear();
    pendingShares.clear();
    releaseFeed();
    if (tab === 'leaderboard' && next !== 'leaderboard') {
      document.getElementById('view-leaderboard')?.classList.remove('active');
      stopLeaderboardContestTimer();
      closeLbRules();
    }
    if (next !== 'stories' || tab !== 'stories') category = '';
    storyId = null;
    closeCommunityPanel();
    if (next === null && screen) {
      const view = document.getElementById('view-community');
      view.replaceChildren();
      view.onclick = null;
      view.onsubmit = null;
    }
    tab = next;
    catchPhoto = targetPhoto;
    screen = null;
    document.getElementById('com-composer')?.close();
    window.carpoolLib?.closeDialog?.();
    const panel = document.getElementById('com-dialog');
    if (panel) {
      panel.close();
      panel.replaceChildren();
    }
  }

  function leaderboardActive() {
    return state.view === 'community' && tab === 'leaderboard';
  }

  function changeTab(next, article = null, mine = false) {
    navigate(next);
    storyId = article;
    if (typeof window.trackAppPage === 'function') {
      window.trackAppPage(next === 'leaderboard' ? 'leaderboard'
        : next === 'stories' ? 'community_stories'
        : next === 'carpool' ? 'community_carpool'
        : 'community_feed');
    }
    const loading = render(mine);
    document.getElementById('main').scrollTop = 0;
    window.scrollTo(0, 0);
    return loading;
  }

  function openCarpool(highlightId = null, prefillBoat = null, filter = null, source = null) {
    if (source === 'home') window.trackEntryClick?.('carpool_from_home');
    else if (source === 'merchant') window.trackEntryClick?.('carpool_from_merchant');
    else if (source === 'community') window.trackEntryClick?.('carpool_from_community');
    else if (prefillBoat || highlightId) window.trackEntryClick?.('carpool_from_merchant');
    window.carpoolLib?.setPendingOptions?.({ highlightId, prefillBoat, filter });
    if (typeof switchView === 'function' && !document.getElementById('view-community')?.classList.contains('active')) {
      switchView('community', { communityTab: 'carpool' });
      return;
    }
    changeTab('carpool');
  }

  function render(mine = false) {
    const view = document.getElementById('view-community');
    const user = state.user?.id || null;
    if (screen?.user === user && screen?.body?.isConnected) {
      if (leaderboardActive()) renderLeaderboardView();
      return;
    }

    releaseFeed();
    closeCommunityPanel();
    document.getElementById('header-title').textContent = '釣港圈';
    const feedHeader = tab === 'feed' && sb
      ? (user
        ? `<div class="com-feed-filter" role="group" aria-label="動態篩選">
            <button type="button" class="filter-chip active" data-com-action="filter" data-id="all" aria-pressed="true">全部</button>
            <button type="button" class="filter-chip" data-com-action="filter" data-id="mine" aria-pressed="false">我的</button>
            <span class="com-feed-font-slot"></span>
          </div><button type="button" class="ui-glass-card com-compose-entry" data-com-action="compose">${avatarHtml(state.user.avatar)}分享你的釣魚生活...</button>`
        : `<div class="com-feed-filter" role="group" aria-label="字體大小">
            <span class="com-feed-font-slot"></span>
          </div><button type="button" class="ui-glass-card com-compose-entry com-compose-guest" data-com-action="compose">${avatarHtml(null)}登入後分享你的釣魚生活...</button>`)
      : '';
    view.innerHTML = '<div class="ui-seg com-tabs" role="group" aria-label="釣港圈分頁">' +
      Object.entries(tabs).map(([key, label]) => `<button type="button" class="ui-seg-btn ${key === tab ? 'active' : ''}"
        data-com-action="tab" data-id="${key}" aria-pressed="${key === tab}">${label}</button>`).join('') + '</div>' +
      feedHeader +
      (leaderboardActive() ? '<button type="button" id="lb-rules-info" onclick="openLbRules()">ⓘ 上榜條件</button>' : '') +
      (tab === 'leaderboard' ? '<div id="view-leaderboard" class="active"></div>' : '<div class="com-body"></div>');
    const body = view.lastElementChild;
    const current = screen = {
      body, user, tab, storyId, catchPhoto, mine: user ? mine : false, posts: [], stories: [], expanded: new Map()
    };
    const fontSlot = view.querySelector('.com-feed-filter .com-feed-font-slot');
    if (fontSlot) window.hkfTextSize?.mount(body, fontSlot);
    catchPhoto = undefined;
    view.onclick = event => handleClick(event, current);
    view.onsubmit = event => submitComment(event, current);

    if (user && sb && !storyId) loadNotificationBell(current);
    if (!sb) {
      renderGuestLoginPrompt('community', body);
    } else if (tab === 'leaderboard') {
      state.lbServerFailed = false;
      renderLeaderboardView();
      loadLeaderboardPromo();
    } else if (tab === 'carpool') {
      return window.carpoolLib?.renderTab?.(body);
    } else {
      const loading = loadScreen(current);
      if (user && tab === 'feed' && typeof sb.channel === 'function') {
        current.channel = sb.channel('community-v1', { config: { private: true } })
          .on('broadcast', { event: 'post-removed' }, () => refreshVisiblePosts(current))
          .subscribe();
      }
      return loading;
    }
  }

  async function refreshVisiblePosts(current) {
    if (!isCurrent(current) || !current.posts.length) return;
    const snapshot = current.posts.slice();
    const feed = current.posts;
    try {
      const visible = new Set(await rpc(sb, 'visible_posts', { p_ids: snapshot.map(post => post.id) }));
      if (!isCurrent(current) || feed !== current.posts) return;
      const checked = new Set(snapshot.map(post => post.id));
      current.body.querySelectorAll('[data-post-id]').forEach(article => {
        const id = article.dataset.postId;
        if (checked.has(id) && !visible.has(id)) article.remove();
      });
      updateFeedState(current);
    } catch (error) {
      // The next visit will re-read the feed through the same visibility rules.
    }
  }

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && screen?.tab === 'feed' && state.user) refreshVisiblePosts(screen);
  });

  function isCurrent(current) {
    return screen === current && state.view === 'community' && (state.user?.id || null) === current.user;
  }

  function empty(text) {
    return `<div class="com-empty" role="status">${esc(text)}</div>`;
  }

  function bucketPath(path) {
    return typeof path === 'string' && path === path.trim() && !/[:%?#\\\x00-\x1f\x7f]/.test(path) &&
      path.split('/').every(part => part && part !== '.' && part !== '..');
  }

  const SIGNED_URL_TTL_SEC = 3600;
  const SIGNED_URL_REUSE_MS = 45 * 60 * 1000;
  const SIGNED_CACHE_LIMIT = 240;
  const signedMemCache = new Map();

  function signedStorageKey(bucket) {
    return 'hk_com_signed_v1:' + bucket;
  }

  function loadSignedCache(bucket) {
    let map = signedMemCache.get(bucket);
    if (map) return map;
    map = new Map();
    signedMemCache.set(bucket, map);
    try {
      const raw = sessionStorage.getItem(signedStorageKey(bucket));
      if (raw) {
        const parsed = JSON.parse(raw);
        const now = Date.now();
        if (parsed && typeof parsed === 'object') {
          for (const [k, v] of Object.entries(parsed)) {
            if (v && typeof v.u === 'string' && Number(v.e) > now + 60000) {
              map.set(k, { u: v.u, e: Number(v.e) });
            }
          }
        }
      }
    } catch (_) {}
    return map;
  }

  function persistSignedCache(bucket, map) {
    try {
      const now = Date.now();
      const entries = [];
      for (const [k, v] of map.entries()) {
        if (v && v.e > now + 60000) entries.push([k, v]);
      }
      const trimmed = entries.slice(-SIGNED_CACHE_LIMIT);
      if (trimmed.length !== map.size) {
        map.clear();
        for (const [k, v] of trimmed) map.set(k, v);
      }
      sessionStorage.setItem(signedStorageKey(bucket), JSON.stringify(Object.fromEntries(trimmed)));
    } catch (_) {}
  }

  async function getSignedUrlsCached(db, bucket, rawPaths) {
    const paths = [...new Set((rawPaths || []).filter(bucketPath))];
    const out = new Map();
    if (!paths.length || !db) return out;
    const cache = loadSignedCache(bucket);
    const now = Date.now();
    const missing = [];
    for (const p of paths) {
      const hit = cache.get(p);
      if (hit && hit.e > now + 60000) out.set(p, hit.u);
      else missing.push(p);
    }
    if (!missing.length) return out;
    let changed = false;
    const exp = now + SIGNED_URL_REUSE_MS;
    for (let index = 0; index < missing.length; index += 100) {
      try {
        const { data, error } = await db.storage.from(bucket).createSignedUrls(missing.slice(index, index + 100), SIGNED_URL_TTL_SEC);
        if (!error && Array.isArray(data)) {
          for (const item of data) {
            if (item && item.path && item.signedUrl) {
              out.set(item.path, item.signedUrl);
              cache.set(item.path, { u: item.signedUrl, e: exp });
              changed = true;
            }
          }
        }
      } catch {
        // Leave posts and moderation controls available if a batch fails.
      }
    }
    if (changed) persistSignedCache(bucket, cache);
    return out;
  }

  async function getCovers(db, items, photos = []) {
    const inlinePaths = photos.map(photo => photo?.path).filter(bucketPath);
    const paths = [...new Set([...items.map(item => item.cover_path).filter(bucketPath), ...inlinePaths])];
    return getSignedUrlsCached(db, coverBucket, paths);
  }

  async function loadScreen(current) {
    const request = current.load = {};
    const isLatest = () => isCurrent(current) && current.load === request;
    current.body.innerHTML = '<p class="com-status" role="status">載入中…</p>';
    if (current.tab === 'feed') updateFeedState(current);
    try {
      if (current.tab === 'feed') {
        const [posts, operations] = await Promise.all([
          rpc(sb, 'feed', { p_before: null, p_before_id: null, p_mine: current.mine }).then(rows => rows || []),
          current.mine ? null : rpc(sb, 'operations').catch(() => null)
        ]);
        if (!isLatest()) return;
        const highlights = operations?.highlights || [];
        await signPostPhotos(sb, [...posts, ...highlights]);
        if (!isLatest()) return;
        current.highlights = highlights;
        current.posts = posts;
        current.expanded.clear();
        const highlighted = new Set(current.highlights.map(p => p.id));
        const announcement = operations?.announcement
          ? '<section class="ui-glass-card com-post"><div class="com-post-copy"><strong>官方公告</strong><p style="white-space:pre-wrap">' + esc(operations.announcement) + '</p></div></section>' : '';
        const feedCards = [...current.highlights, ...current.posts.filter(p => !highlighted.has(p.id))];
        current.body.innerHTML = announcement + feedCards.map((p, idx) => postHtml(p, idx)).join('');
        if (current.posts.length === 20) current.body.insertAdjacentHTML('beforeend', morePostsButton);
        if (current.catchPhoto !== undefined) revealCatchPost(current);
        else updateFeedState(current);
      } else if (current.storyId) {
        const story = await rpc(sb, 'story', { p_id: current.storyId });
        if (!isLatest()) return;
        current.story = story;
        const photos = Array.isArray(story?.photos) ? story.photos.slice(0, 6) : [];
        const covers = story ? await getCovers(sb, [story], photos) : new Map();
        if (!isLatest()) return;
        const title = document.getElementById('header-title');
        title.innerHTML = '<button type="button" class="com-back" aria-label="返回釣友故事">‹</button> ';
        title.append(document.createTextNode(story?.title || '釣友故事'));
        title.firstElementChild.onclick = () => changeTab('stories');
        current.body.innerHTML = story ? articleHtml(story, covers) : empty('呢篇故事暫時未能查看');
        if (story) {
          for (const field of current.body.querySelectorAll('[data-story-text]')) {
            appendStoryText(field, story[field.dataset.storyText]);
          }
          const articleCopy = current.body.querySelector('.com-article-copy');
          const noticeText = story.ai_image_notice === 'partial' || story.ai_image_notice === 'full' ? aiImageNotices[story.ai_image_notice] : '';
          if (noticeText && articleCopy) {
            const notice = document.createElement('p');
            notice.className = 'com-ai-notice';
            notice.textContent = noticeText;
            articleCopy.prepend(notice);
          }
          renderStoryBody(current.body.querySelector('.com-story-body'), story.body, photos, covers);
          window.hkfTextSize?.mount(articleCopy, current.body.querySelector('.com-font-slot'));
        }
      } else {
        // The RPC returns a single JSON array containing every published story.
        current.stories = await rpc(sb, 'story_list') || [];
        let legacyIssues;
        current.storyIssues = new Map(current.stories.map(story => {
          let issue = story.issue_no;
          if (!Number.isInteger(issue) || issue <= 0) {
            legacyIssues ??= legacyStoryIssues(current.stories);
            issue = legacyIssues.get(story.id);
          }
          return [story.id, chineseNumber(issue)];
        }));
        current.covers = await getCovers(sb, current.stories);
        if (isCurrent(current)) paintStories(current);
      }
    } catch (error) {
      if (!isLatest()) return;
      current.body.innerHTML = empty('暫時載入唔到釣港圈') +
        '<button type="button" class="btn btn-outline com-more" data-com-action="retry">再試一次</button>';
      if (current.tab === 'feed') {
        current.catchPhoto = undefined;
        updateFeedState(current);
      }
    }
  }

  const morePostsButton = '<button type="button" class="btn btn-outline com-more" data-com-action="more-posts">睇更多動態</button>';

  function updateFeedState(current) {
    current.body.parentElement?.querySelectorAll('[data-com-action="filter"]').forEach(button => {
      const active = (button.dataset.id === 'mine') === current.mine;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
    });
    current.body.querySelector('.com-feed-empty')?.remove();
    if (!current.body.querySelector('.com-post, .com-more, .com-status')) {
      current.body.insertAdjacentHTML('beforeend',
        `<div class="com-empty com-feed-empty" role="status">${current.mine ? '你仲未發過貼文' : '暫時未有動態'}</div>`);
    }
  }

  function revealCatchPost(current) {
    // The feed has no catch ID. Publishing copies the catch's uploaded photo URL.
    const matches = current.posts.filter(post => post?.mine && current.catchPhoto && post.photo_url === current.catchPhoto);
    const id = matches.length === 1 ? matches[0].id : null;
    const article = id == null ? null : [...current.body.querySelectorAll('[data-post-id]')]
      .find(item => item.dataset.postId === String(id));
    if (!article && !current.mine) {
      current.mine = true;
      loadScreen(current);
      return;
    }
    current.catchPhoto = undefined;
    updateFeedState(current);
    if (!article) return;
    article.classList.add('com-post-highlight');
    article.scrollIntoView({block: 'start'});
    setTimeout(() => article.classList.remove('com-post-highlight'), 2000);
  }

  async function loadMorePosts(current, button) {
    button.disabled = true;
    try {
      const last = current.posts[current.posts.length - 1];
      const next = await rpc(sb, 'feed', { p_before: last.created_at, p_before_id: last.id, p_mine: current.mine }) || [];
      if (!isCurrent(current) || !button.isConnected) return;
      await signPostPhotos(sb, next);
      if (!isCurrent(current) || !button.isConnected) return;
      const offset = current.posts.length;
      current.posts.push(...next);
      button.insertAdjacentHTML('beforebegin', next.map((p, idx) => postHtml(p, offset + idx)).join(''));
      if (next.length < 20) button.remove();
    } catch (error) {
      if (isCurrent(current) && button.isConnected) showToast(errorMessage(error, '暫時未能完成，請再試。'));
      return;
    } finally {
      button.disabled = false;
    }
    updateFeedState(current);
  }

  function menu(kind, item) {
    if (!state.user) return '';
    const label = kind === 'comment' ? '留言選單' : '動態選單';
    const control = (action, text) => `<button type="button" data-com-action="${action}"
      data-kind="${kind}" data-id="${esc(item.id)}">${text}</button>`;
    const own = item.mine ? '' : control('report', '檢舉') + control('block', '封鎖此用戶');
    return `<details class="com-menu"><summary aria-label="${label}">⋯</summary><div>
      ${own}${item.mine || item.can_delete ? control('delete', '刪除') : ''}</div></details>`;
  }

  function catchPickerDetails(item) {
    return [item.species, weightText(item.weight), item.length ? item.length + ' cm' : '未填長度']
      .map(esc).join(' · ');
  }

  function relatedCatchDetails(item, showEmptyLength = true, hideEmpty = false) {
    const facts = [
      ['魚種', item.species],
      ['重量', item.weight_kg == null ? null : weightText(item.weight_kg)]
    ];
    if (item.length_cm || (showEmptyLength && !hideEmpty)) facts.push(['長度', item.length_cm ? item.length_cm + ' cm' : null]);
    const rows = hideEmpty ? facts.filter(([, value]) => !!value) : facts;
    if (!rows.length) return '';
    return `<div class="com-related-catch">${rows.map(([label, value]) =>
      `<div><strong>${label}：</strong>${esc(value || '未填')}</div>`).join('')}</div>`;
  }

  function postTags(tags = []) {
    return tags.length ? `<ul class="com-post-tags">${tags.map(tag => `<li>#${esc(tag)}</li>`).join('')}</ul>` : '';
  }

  const postPhotoBucket = 'community-post-photos';

  async function signPostPhotos(db, items) {
    const paths = [...new Set(items.flatMap(item => item.photo_paths || []).filter(bucketPath))];
    if (!paths.length) return;
    const urls = await getSignedUrlsCached(db, postPhotoBucket, paths);
    for (const item of items) item.photoUrls = (item.photo_paths || []).map(path => urls.get(path));
  }

  const postCategories = ['魚獲分享', '釣魚日常', '釣魚交流'];
  const popularTags = [...postCategories, '其他'];
  const storyAreas = ['香港', '秘點', '中西區', '灣仔', '東區', '南區', '油尖旺', '深水埗', '九龍城',
    '黃大仙', '觀塘', '荃灣', '屯門', '元朗', '北區', '大埔', '西貢', '沙田', '葵青', '離島',
    '魚排', '碼頭', '馬灣', '大澳', '石澳', '大美督', '港珠橋墩', '流浮山蠔排', '其他'];
  const postTextLimit = textLimit;
  const postPhotoLimit = 4;
  const postTooLong = errors.COMMUNITY_TOO_LONG;
  const publishUnavailable = '動態發佈服務暫未就緒，請稍後再試。';

  function openComposer(current) {
    if (!isCurrent(current)) return;
    if (tutorialOn()) { showToast('教學期間未能發佈動態。'); return; }
    const db = sb;
    const draft = {
      id: newUuid(), category: '釣魚日常', body: '', photos: [], catchItem: null,
      tags: [], onlyMe: false
    };
    const panel = document.createElement('dialog');
    panel.id = 'com-composer';
    panel.className = 'ui-glass-card com-composer';
    panel.setAttribute('aria-labelledby', 'com-composer-title');
    document.body.append(panel);
    let step = 'edit';
    let busy = false;
    let editScroll = 0;
    const canWrite = () => isCurrent(current) && sb === db && panel.open && !tutorialOn();
    const visibilityText = () => draft.onlyMe ? '僅自己可見' : '公開';
    const choice = (action, value, label, selected) => `<button type="button" class="filter-chip${selected ? ' active' : ''}"
      data-post-action="${action}" value="${esc(value)}" aria-pressed="${selected}">${esc(label)}</button>`;
    const row = (action, title, value) => `<button type="button" class="com-composer-row" data-post-action="${action}">
      <span>${title}</span><span>${esc(value)} ›</span></button>`;
    const availableCatches = () => state.catches.filter(item =>
      item.isMine && item.userId === current.user && !item.isDemo && !item.isTest && !item.adminExcluded &&
      !item.unsynced && !item.imported && uuid.test(item.id));

    function photosHtml(preview) {
      const sortable = !preview && draft.photos.length > 1;
      return draft.photos.map((photo, index) => `<figure>
        <img class="user-photo" draggable="false" ${sortable ? `data-photo-index="${index}"` : ''} src="${esc(photo.url)}" alt="相片 ${index + 1}">
        ${index === 0 ? '<figcaption>封面</figcaption>' : ''}
        ${preview ? '' : `<div class="com-photo-actions">
          <button type="button" data-post-action="remove" value="${index}" aria-label="移除相片 ${index + 1}">×</button>
        </div>`}</figure>`).join('');
    }

    function paint(next) {
      if (step === 'edit' && next !== 'edit') editScroll = panel.querySelector('.com-composer-body').scrollTop;
      step = next;
      const titles = { edit: '發佈動態', preview: '發佈預覽', catch: '選擇魚獲紀錄',
        tags: '選擇主題標籤', visibility: '公開設定' };
      panel.innerHTML = `<header class="com-composer-header">
        <button type="button" class="btn btn-outline" data-post-action="back">返回</button>
        <h2 id="com-composer-title" tabindex="-1">${titles[step]}</h2>
        ${step === 'edit' ? '<button type="button" class="btn btn-primary" data-post-action="preview">預覽</button>' : ''}
        ${step === 'tags' ? '<button type="button" class="btn btn-primary" data-post-action="edit">完成</button>' : ''}
      </header><div class="com-composer-body"></div>`;
      const body = panel.lastElementChild;
      let content;
      if (step === 'edit') {
        const photoLim = activePhotoLimit();
        const countLabel = isAdminUser()
          ? `${Array.from(draft.body).length} 字（管理員無上限）`
          : `${Array.from(draft.body).length} / ${postTextLimit}`;
        content = `<textarea rows="4" aria-label="動態內容" placeholder="分享你的釣魚生活...">${esc(draft.body)}</textarea>
          <div class="com-composer-count" aria-live="polite">${countLabel}</div>
          <div class="com-composer-photos">${photosHtml(false)}</div>
          ${draft.photos.length < photoLim ? `<label class="btn btn-outline com-add-photos">新增照片（最多 ${photoLim} 張）<input type="file" accept="image/*" multiple></label>` : ''}
          <p class="com-composer-note">${draft.photos.length} / ${photoLim} 張相片${draft.photos.length > 1 ? ' · 拖拉相片可改次序' : ''}</p>
          ${row('catch', '關聯魚獲', draft.catchItem ? draft.catchItem.species : '選填')}
          ${row('tags', '主題標籤', draft.tags.length ? `${draft.tags.length} / ${popularTags.length}` : '必選')}
          ${postTags(draft.tags)}
          ${row('visibility', '公開設定', visibilityText())}`;
      } else if (step === 'preview') {
        content = `<p class="com-preview-copy">${esc(draft.body)}</p>
          <div class="com-composer-photos com-preview-photos">${photosHtml(true)}</div>
          ${draft.catchItem ? relatedCatchDetails({
            species: draft.catchItem.species, weight_kg: draft.catchItem.weight, length_cm: draft.catchItem.length
          }) : ''}
          ${postTags(draft.tags)}
          <button type="button" class="btn btn-primary" data-post-action="publish">確認發佈</button>`;
      } else if (step === 'catch') {
        const catches = availableCatches();
        content = row('pick-catch', '不關聯魚獲', '') + catches.map(item =>
          `<button type="button" class="com-composer-row" data-post-action="pick-catch" value="${esc(item.id)}">${catchPickerDetails(item)}</button>`).join('');
        if (!catches.length) content += '<p class="com-composer-note">暫時未有已同步魚獲紀錄</p>';
      } else if (step === 'tags') {
        content = `<div class="com-composer-choices">${popularTags.map(tag =>
          choice('tag', tag, '#' + tag, draft.tags.includes(tag))).join('')}</div>
          <p class="com-composer-note">${draft.tags.length} / ${popularTags.length} 個標籤</p>`;
      } else {
        content = choice('pick-visibility', 'public', '公開（所有用戶可見）', !draft.onlyMe) +
          choice('pick-visibility', 'private', '僅自己可見', draft.onlyMe);
      }
      body.innerHTML = content + '<p class="com-error" role="alert"></p>';
      if (panel.open) panel.querySelector('h2').focus({preventScroll: true});
      if (step === 'edit') body.scrollTop = editScroll;
    }

    const tagsRequired = '請至少揀一個標籤。';
    const status = message => { panel.querySelector('.com-error').textContent = message; };
    function toggleTag(tag) {
      if (draft.tags.includes(tag)) draft.tags = draft.tags.filter(value => value !== tag);
      else draft.tags.push(tag);
      draft.category = draft.tags.find(value => postCategories.includes(value)) || '釣魚日常';
      const scroll = panel.lastElementChild.scrollTop;
      paint('tags');
      panel.lastElementChild.scrollTop = scroll;
      [...panel.querySelectorAll('[data-post-action="tag"]')].find(button => button.value === tag)?.focus({preventScroll: true});
    }

    const bodyTooLong = () => !isAdminUser() && Array.from(draft.body).length > postTextLimit;
    function canPublish() {
      if (canWrite()) return true;
      if (panel.open) status('而家未能發佈動態。');
      return false;
    }

    async function publish() {
      if (!canPublish()) return;
      if (bodyTooLong()) { status(postTooLong); return; }
      if (!draft.tags.length) { status(tagsRequired); return; }
      busy = true;
      panel.querySelectorAll('button').forEach(control => { control.disabled = true; });
      status('');
      let uploading = true;
      try {
        const bucket = draft.photos.length ? db.storage.from(postPhotoBucket) : null;
        for (const photo of draft.photos) {
          if (photo.path) continue;
          let file;
          try {
            file = await stripImageMeta(photo.file, { maxEdge: 1280, quality: 0.80 });
          } catch (error) {
            if (canPublish()) {
              status(error?.message?.startsWith('呢張相讀唔到') ? error.message : '暫時未能處理相片，請再試。');
            }
            return;
          }
          if (!canPublish()) return;
          const path = `${current.user}/${draft.id}_${newUuid()}.jpg`;
          const { error } = await bucket.upload(path, file, { upsert: false, cacheControl: '31536000', contentType: 'image/jpeg' });
          if (error) throw error;
          photo.path = path;
        }
        if (!canPublish()) return;
        uploading = false;
        const { data: published, error, status: httpStatus } = await db.rpc('community_publish_user_post', {
          p_id: draft.id, p_category: draft.category, p_body: draft.body.trim(),
          p_photo_paths: draft.photos.map(photo => photo.path), p_catch: draft.catchItem?.id || null,
          p_area: null, p_tags: draft.tags, p_only_me: draft.onlyMe
        });
        if (error) {
          if (httpStatus === 404) {
            if (canPublish()) status(publishUnavailable);
            return;
          }
          throw error;
        }
        if (!published) throw new Error('COMMUNITY_UNAVAILABLE');
        if (!isCurrent(current) || !panel.open) return;
        panel.close();
        current.mine = draft.onlyMe;
        loadScreen(current);
        showToast('已發佈動態');
        if (!draft.onlyMe) setTimeout(() => window.pushLib?.promptIfEligible?.('community_post'), 220);
      } catch (error) {
        if (canPublish()) {
          const unavailable = error?.code === 'PGRST202' || Number(error?.statusCode ?? error?.status) === 404
            || (uploading && /bucket not found/i.test(error?.message));
          const fallback = uploading ? '暫時未能上載相片，請再試。' : '暫時未能發佈，請再試。';
          status(unavailable ? publishUnavailable : errorMessage(error, fallback));
        }
      } finally {
        busy = false;
        panel.querySelectorAll('button').forEach(control => { control.disabled = false; });
      }
    }

    panel.onclick = event => {
      const button = event.target.closest('button[data-post-action]');
      if (!button || busy) return;
      const { postAction: action } = button.dataset;
      const value = button.value;
      if (action === 'back') {
        if (step === 'edit') panel.close();
        else paint('edit');
      } else if (action === 'remove') {
        URL.revokeObjectURL(draft.photos.splice(Number(value), 1)[0].url);
        editScroll = panel.lastElementChild.scrollTop;
        paint('edit');
      } else if (action === 'pick-catch') {
        draft.catchItem = availableCatches().find(item => item.id === value) || null;
        paint('edit');
      } else if (action === 'tag') toggleTag(value);
      else if (action === 'pick-visibility') {
        draft.onlyMe = value === 'private';
        paint('edit');
      } else if (action === 'preview') {
        if (bodyTooLong()) status(postTooLong);
        else if (!draft.tags.length) status(tagsRequired);
        else if (draft.body.trim() || draft.photos.length) paint('preview');
        else status('請輸入文字或新增相片。');
      } else if (action === 'publish') publish();
      else paint(action);
    };

    panel.oninput = event => {
      const field = event.target;
      if (field.tagName !== 'TEXTAREA') return;
      const chars = Array.from(field.value);
      if (!isAdminUser() && chars.length > postTextLimit && !event.isComposing) {
        field.value = chars.slice(0, postTextLimit).join('');
      }
      draft.body = field.value;
      panel.querySelector('.com-composer-count').textContent = isAdminUser()
        ? `${Array.from(draft.body).length} 字（管理員無上限）`
        : `${Array.from(draft.body).length} / ${postTextLimit}`;
    };
    panel.addEventListener('compositionend', event => {
      event.target.dispatchEvent(new Event('input', {bubbles: true}));
    });
    const appendDraftFiles = files => {
      if (!files || !files.length) return;
      const photoLim = activePhotoLimit();
      const slots = photoLim - draft.photos.length;
      draft.photos.push(...files.slice(0, slots).map(file => ({file, url: URL.createObjectURL(file)})));
      editScroll = panel.lastElementChild.scrollTop;
      paint('edit');
      if (files.length > slots) status(`最多可新增 ${photoLim} 張相片。`);
    };
    panel.addEventListener('click', async event => {
      const addLabel = event.target.closest('.com-add-photos');
      if (!addLabel || busy) return;
      if (window.Capacitor?.getPlatform?.() !== 'ios' || !window.Capacitor?.Plugins?.Camera || typeof window.hkfPickAlbumPhotos !== 'function') return;
      event.preventDefault();
      const slots = Math.max(1, activePhotoLimit() - draft.photos.length);
      const picked = await window.hkfPickAlbumPhotos({ multiple: true, limit: slots });
      if (picked === undefined) { addLabel.querySelector('input[type="file"]')?.click(); return; }
      appendDraftFiles(picked);
    });
    panel.onchange = event => {
      const field = event.target;
      if (field.type !== 'file') return;
      appendDraftFiles([...field.files]);
    };
    let drag = null;
    panel.addEventListener('pointerdown', event => {
      const image = event.target.closest('[data-photo-index]');
      if (!image || !event.isPrimary || event.button !== 0) return;
      drag = { image, pointerId: event.pointerId, target: null };
      try { image.setPointerCapture(event.pointerId); } catch {}
      image.classList.add('com-photo-dragging');
    });
    const elementAt = event => document.elementFromPoint(event.clientX, event.clientY);
    const inPhotoGrid = event => !!elementAt(event)?.closest('.com-composer-photos');
    const photoAt = event => elementAt(event)
      ?.closest('.com-composer-photos figure')?.querySelector('[data-photo-index]');
    panel.addEventListener('pointermove', event => {
      if (drag?.pointerId !== event.pointerId) return;
      drag.target?.classList.remove('com-photo-drop');
      const target = photoAt(event);
      if (target || !inPhotoGrid(event)) drag.target = target === drag.image ? null : target;
      drag.target?.classList.add('com-photo-drop');
    });
    const clearDrag = event => {
      if (drag?.pointerId !== event.pointerId) return;
      drag.image.classList.remove('com-photo-dragging');
      drag.target?.classList.remove('com-photo-drop');
      drag = null;
    };
    panel.addEventListener('pointercancel', clearDrag);
    panel.addEventListener('lostpointercapture', clearDrag);
    panel.addEventListener('pointerup', event => {
      if (drag?.pointerId !== event.pointerId) return;
      const from = Number(drag.image.dataset.photoIndex);
      if (!inPhotoGrid(event)) drag.target = null;
      const dropTarget = photoAt(event) || drag.target;
      const to = Number(dropTarget?.dataset.photoIndex);
      clearDrag(event);
      if (!Number.isInteger(to) || to === from) return;
      draft.photos.splice(to, 0, draft.photos.splice(from, 1)[0]);
      editScroll = panel.lastElementChild.scrollTop;
      paint('edit');
    });
    panel.oncancel = event => {
      if (busy || step !== 'edit') event.preventDefault();
      if (!busy && step !== 'edit') paint('edit');
    };
    panel.onclose = () => {
      draft.photos.forEach(photo => URL.revokeObjectURL(photo.url));
      panel.remove();
    };
    paint('edit');
    fitDialogViewport(panel);
    panel.showModal();
    panel.querySelector('h2').focus();
  }

  function postHtml(post, postIndex = 99) {
    const time = `<time datetime="${esc(post.created_at)}">${relativeTime(post.created_at)}</time>`;
    const caption = post.caption ? `<p>${esc(post.caption)}</p>` : '';
    const rawPhotos = post.category
      ? (post.photoUrls && post.photoUrls.length ? post.photoUrls : [post.photo_url])
      : [post.photo_url];
    const photos = rawPhotos.filter(url => typeof url === 'string' && /^(https:\/\/|\/(?![/\\\t\r\n]))/i.test(url))
      .slice(0, 9);
    const isCelebration = Array.isArray(post.tags) && post.tags.includes('上榜喜報');
    const visibleTags = (post.tags || []).filter(t => t !== '上榜喜報');
    const celebrationBoard = /品種王者/.test(post.caption || '') ? 'species' : /數量王者/.test(post.caption || '') ? 'quantity' : 'biggest';
    const celebrationCta = isCelebration ? `<div class="com-celebration-cta-row">
      <button type="button" class="com-cel-btn com-cel-btn-rank" data-com-action="view-lb" data-lb-type="${celebrationBoard}">🏆 查看排名 ›</button>
      <button type="button" class="com-cel-btn com-cel-btn-wa" data-com-action="share-celebration" data-id="${esc(post.id)}">分享到 WhatsApp</button>
    </div>` : '';
    const copy = `<div class="com-post-copy">
      ${isCelebration ? '<span class="com-celebration-badge">🏆 上榜喜報</span>' : ''}
      ${caption}${post.species || post.weight_kg != null || post.length_cm ? relatedCatchDetails(post, !!post.category, isCelebration) : ''}
      ${postTags(visibleTags)}${celebrationCta}</div>`;
    const nameCls = 'com-author-name' + (post.is_admin ? ' is-admin' : '');
    const adminBadge = post.is_admin ? '<span class="com-admin-badge">官方</span>' : '';
    return `<article class="com-post ui-glass-card${post.category ? ' com-user-post' : ''}${isCelebration ? ' is-celebration' : ''}" data-post-id="${esc(post.id)}">
      <header class="com-byline">
        ${post.mine ? `<span data-own-avatar>${avatarHtml(state.user?.avatar ?? post.avatar)}</span>` : avatarHtml(post.avatar)}
        <div class="com-name"><span class="com-name-row"><strong class="${nameCls}">${esc(post.name)}</strong>${adminBadge}${founderTag(Number(post.founder_no))}</span>
          <span class="com-meta">${time}${post.public_area ? ' · ' + esc(post.public_area) : ''}</span></div>
        ${menu('post', post)}
      </header>
      <div class="com-post-photos com-photos-${Math.min(photos.length, 4)}">${photos.map((url, index) => {
        const alt = post.category ? (index === 0 ? '封面' : '動態相片 ' + (index + 1)) : (post.species || '');
        if (index >= 3) {
          return `<button type="button" data-com-action="zoom-photo" data-full-src="${esc(url)}" data-alt="${esc(alt)}" hidden></button>`;
        }
        const eager = postIndex < 2 && index === 0;
        const image = picture(url, alt, 'com-photo', eager ? 'eager' : 'lazy', eager ? 'high' : '');
        const more = photos.length > 3 && index === 2 ? `<span class="com-photos-more">+${photos.length - 3}</span>` : '';
        return `<button type="button" data-com-action="zoom-photo" data-full-src="${esc(url)}" data-alt="${esc(alt)}">${image}${more}</button>`;
      }).join('')}</div>${copy}
      <div class="com-discussion" data-kind="post" data-id="${esc(post.id)}">${discussionHtml(post.discussion, undefined, true)}</div>
    </article>`;
  }

  function discussionHtml(data, all, preview = false, sheet = false) {
    if (!data) return '';
    const comments = preview ? data.comments.slice(0, 2) : all || data.comments;
    const moreLabel = preview ? `睇全部 ${data.comment_count} 條留言` : all ? '睇更多留言' : '睇全部留言';
    return `<div class="com-actions">
      <button type="button" data-com-action="like" aria-pressed="${data.liked}"><span aria-hidden="true">${data.liked ? '♥' : '♡'}</span> 讚好 ${data.likes}</button>
      <button type="button" data-com-action="comment">留言 ${data.comment_count}</button>
    </div>
    ${sheet ? '<div class="com-panel-comments">' : ''}
    ${comments.length ? '<ul class="com-comments">' + comments.map(comment => `<li>
      <div><strong class="com-author-name${comment.is_admin ? ' is-admin' : ''}">${esc(comment.name)}</strong>${comment.is_admin ? '<span class="com-admin-badge">官方</span>' : ''}<span>：${esc(comment.body)}</span></div>${menu('comment', comment)}
    </li>`).join('') + '</ul>' : ''}
    ${comments.length < data.comment_count ? `<button type="button" class="com-link" data-com-action="more-comments">${moreLabel}</button>` : ''}
    ${sheet ? '</div>' : ''}
    ${preview ? '' : (state.user ? `<form class="com-comment-form">
      <div class="com-text-field">
        <input name="body" type="text" data-com-limit aria-label="留言（最多 ${textLimit} 字）" placeholder="${isAdminUser() ? '寫低你嘅留言' : `寫低你嘅留言（最多 ${textLimit} 字）`}" required>
        ${textCounter}
      </div>
      <button class="btn btn-primary" type="submit">送出</button>
      <span class="com-error" role="alert"></span>
    </form>` : `<div class="com-guest-comment-cta">
      <button type="button" class="btn btn-primary" data-com-action="guest-login">登入後即可留言</button>
    </div>`)}`;
  }

  // Postgres timestamps can have more fractional digits than Date.parse preserves.
  const timestampFraction = value => Number(String(value ?? '').match(/\.\d+/)?.[0] || 0);

  function legacyStoryIssues(stories) {
    const chronological = stories.map(({ id, published_at }) => {
      const time = Date.parse(String(published_at ?? ''));
      if (Number.isNaN(time)) return { id, time: Infinity, fraction: 0 };
      return { id, time, fraction: timestampFraction(published_at) };
    }).sort((a, b) => a.time - b.time || a.fraction - b.fraction ||
      // Reverse the RPC's ascending ID tie-break when assigning issues oldest first.
      (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
    return new Map(chronological.map((story, index) => [story.id, index + 1]));
  }

  function chineseNumber(number, leading = true) {
    const digits = '零一二三四五六七八九';
    if (number < 10) return digits[number];
    const units = [[100000000, '億'], [10000, '萬'], [1000, '千'], [100, '百'], [10, '十']];
    const [place, unit] = units.find(([place]) => number >= place);
    const quotient = Math.floor(number / place);
    const remainder = number % place;
    const prefix = leading && place === 10 && quotient === 1 ? '' : chineseNumber(quotient);
    const suffix = remainder ? (remainder < place / 10 ? '零' : '') + chineseNumber(remainder, false) : '';
    return prefix + unit + suffix;
  }

  function paintStories(current) {
    const showCategories = current.stories.length >= STORY_CATEGORY_MIN;
    if (!showCategories) category = '';
    const list = current.stories.filter(story => !category || story.category === category);
    const featured = list.find(story => story.is_featured);
    const small = list.filter(story => story !== featured);
    const card = story => `<button type="button" class="com-story-card ui-glass-card ${story.is_featured ? 'com-featured' : ''}"
      data-com-action="story" data-id="${esc(story.id)}">
      ${picture(current.covers.get(story.cover_path), '', 'com-story-cover', story.is_featured ? 'eager' : 'lazy', story.is_featured ? 'high' : '')}
      <span class="com-story-copy">
        <strong>${esc(story.title)}</strong><span class="com-meta">投稿者：${esc(story.author_nickname)}</span>
        <span class="com-meta com-story-issue">第${current.storyIssues.get(story.id)}期</span>
      </span>
    </button>`;
    current.body.innerHTML = '<section aria-labelledby="com-stories-title"><h2 id="com-stories-title">釣友故事</h2>' +
      (showCategories ? '<div class="com-categories" role="group" aria-label="故事分類">' +
        categories.map(label => `<button type="button" class="filter-chip ${label === category ? 'active' : ''}" data-com-action="category"
          data-id="${label}" aria-pressed="${label === category}">${label}</button>`).join('') + '</div>' : '') +
      (featured ? card(featured) : '') + '<div class="com-stories">' + small.map(card).join('') + '</div>' +
      (list.length ? '' : empty(category ? '呢個分類暫時未有故事' : '釣友故事即將推出')) + '</section>';
  }

  const demoTag = '（示範內容）';
  const aiImageNotices = {
    partial: '作者提供照片不足，部分以AI圖片還原場景',
    full: '作者沒有提供照片，以AI圖片還原場景'
  };
  function appendStoryText(parent, text) {
    String(text ?? '').split(demoTag).forEach((part, index) => {
      if (index) {
        const tag = document.createElement('span');
        tag.className = 'com-demo';
        tag.textContent = demoTag;
        parent.append(tag);
      }
      parent.append(part);
    });
  }

  function renderStoryBody(container, body, photos, covers) {
    let lines = [];
    function flush() {
      if (!lines.length) return;
      const paragraph = document.createElement('p');
      appendStoryText(paragraph, lines.join('\n'));
      container.append(paragraph);
      lines = [];
    }
    for (const line of String(body ?? '').split(/\r\n|[\r\n]/)) {
      const marker = /^\[相(\d+)\]$/.exec(line);
      if (!marker) { lines.push(line); continue; }
      const photo = /^[1-6]$/.test(marker[1]) && photos[Number(marker[1]) - 1];
      const url = photo && bucketPath(photo.path) && covers.get(photo.path);
      if (!url || !/^https:\/\//i.test(url)) continue;
      flush();
      const figure = document.createElement('figure');
      const button = document.createElement('button');
      button.type = 'button';
      const image = document.createElement('img');
      image.className = 'user-photo';
      image.loading = 'lazy';
      image.alt = '故事相片 ' + marker[1];
      image.src = url;
      button.append(image);
      button.onclick = event => openPhotoZoom(url, image.alt, button, event.detail === 0, '故事相片', true);
      figure.append(button);
      if (photo.caption) {
        const caption = document.createElement('figcaption');
        caption.textContent = photo.caption;
        figure.append(caption);
      }
      container.append(figure);
    }
    flush();
  }

  function articleHtml(story, covers) {
    const facts = [['魚種', story.species], ['重量', weightText(story.weight_kg)], ['地區', story.public_area], ['釣法', story.method]];
    return `<article class="com-article ui-glass-card">
      ${picture(covers.get(story.cover_path), story.title, 'com-photo')}
      <div class="com-article-copy">
        <div class="com-article-row"><p class="com-meta">${esc(story.category)}</p><div class="com-font-slot"></div></div>
        <h1 data-story-text="title"></h1>
        <p class="com-meta">投稿者：<span data-story-text="author_nickname"></span> · <time datetime="${esc(story.published_at)}">${formatDate(story.published_at)}</time></p>
        ${story.pull_quote ? '<blockquote data-story-text="pull_quote"></blockquote>' : ''}
        <div class="com-reading-text">
          <div class="com-story-body"></div>
          <h2 class="com-facts-title">這次釣魚資料</h2>
          <dl class="com-facts">${facts.map(([label, value]) => `<div><dt>${label}</dt><dd>${esc(value || '未填')}</dd></div>`).join('')}</dl>
          ${story.qa.length ? `<h2>訪問 Q&amp;A</h2><dl class="com-qa">${story.qa.map(qa =>
            `<dt>${esc(qa.question)}</dt><dd>${esc(qa.answer)}</dd>`).join('')}</dl>` : ''}
        </div>
      </div>
      <div class="com-discussion" data-kind="story" data-id="${esc(story.id)}">${discussionHtml(story.discussion)}</div>
    </article>`;
  }

  function targetArgs(section) {
    return { p_kind: section.dataset.kind, p_id: section.dataset.id };
  }

  function repaintDiscussion(current, section, discussion) {
    if (!isCurrent(current) || !section.isConnected || section.closest('dialog:not([open])')) return;
    if (!discussion) {
      closeCommunityPanel();
      loadScreen(current);
      return;
    }
    const draft = section.querySelector('input[name="body"]')?.value || '';
    const scrollTop = section.querySelector('.com-panel-comments')?.scrollTop || 0;
    section.innerHTML = discussionHtml(discussion, current.expanded.get(section),
      section.parentElement.matches('.com-post'), !!section.closest('.com-community-panel'));
    const comments = section.querySelector('.com-panel-comments');
    if (comments) comments.scrollTop = scrollTop;
    const field = section.querySelector('input[name="body"]');
    if (field) {
      field.value = draft;
      syncTextCount(field);
    }
  }

  async function refreshDiscussion(current, section, refreshExpanded = false) {
    const args = targetArgs(section);
    if (refreshExpanded && current.expanded.has(section)) {
      const comments = await rpc(sb, 'comments_page', args);
      if (section.isConnected && isCurrent(current)) current.expanded.set(section, comments);
    }
    const discussion = await rpc(sb, 'discussion', args);
    repaintDiscussion(current, section, discussion);
    if (isCurrent(current) && !section.closest('dialog[open]') && section.closest('.com-community-panel')) {
      const card = postDiscussion(current, args.p_id);
      if (card) repaintDiscussion(current, card, discussion);
    }
  }

  async function handleClick(event, current) {
    const button = event.target.closest('button[data-com-action]');
    if (!button || button.disabled) return;
    const { comAction: action, id, kind } = button.dataset;
    const promptLogin = label => {
      if (typeof window.promptGuestLogin === 'function') window.promptGuestLogin(label);
      else if (typeof renderLoginScreen === 'function') renderLoginScreen();
    };
    if (action === 'guest-login') { promptLogin('留言互動'); return; }
    if (action === 'compose') {
      if (!state.user) { promptLogin('發佈動態'); return; }
      openComposer(current);
      return;
    }
    if (action === 'tab') {
      if (id === 'carpool' && tab !== 'carpool') window.trackEntryClick?.('carpool_from_community');
      changeTab(id);
      return;
    }
    if (action === 'story') { changeTab('stories', id); return; }
    if (action === 'view-lb') {
      window.trackEntryClick?.('cel_view_rank');
      const targetBoard = button.dataset.lbType;
      if (targetBoard && ['biggest', 'quantity', 'species'].includes(targetBoard)) state.lbType = targetBoard;
      changeTab('leaderboard');
      return;
    }
    if (action === 'share-celebration') {
      window.trackEntryClick?.('cel_share_wa');
      const post = [...(current.highlights || []), ...(current.posts || [])].find(p => p && String(p.id) === String(id));
      if (post && typeof window.openCelebrationShareModal === 'function') window.openCelebrationShareModal(post);
      return;
    }
    if (action === 'zoom-photo') {
      const buttons = [...button.parentElement.querySelectorAll('[data-com-action="zoom-photo"]')];
      const items = buttons.length ? buttons : [button];
      const urls = items.map(b => b.dataset.fullSrc || b.querySelector('img')?.getAttribute('src') || '');
      const alts = items.map(b => b.dataset.alt || b.querySelector('img')?.alt || '');
      const idx = Math.max(0, items.indexOf(button));
      if (!urls[idx]) return;
      openPhotoZoom(urls[idx], alts[idx], button, event.detail === 0, '動態相片', true, {
        urls, alts, index: idx
      });
      return;
    }
    if (action === 'filter') {
      const mine = id === 'mine';
      if (mine && !state.user) { promptLogin('查看你的動態'); return; }
      if (mine !== current.mine) {
        current.mine = mine;
        current.catchPhoto = undefined;
        loadScreen(current);
      }
      return;
    }
    if (action === 'category') {
      category = category === id ? '' : id;
      paintStories(current);
      current.body.querySelector(`[data-id="${id}"]`).focus();
      return;
    }
    if (action === 'retry') { loadScreen(current); return; }
    if (action === 'more-posts') { loadMorePosts(current, button); return; }
    const section = button.closest('.com-discussion');
    if (section?.parentElement.matches('.com-post') && (action === 'comment' || action === 'more-comments')) {
      openPostComments(current, section);
      return;
    }
    if (action === 'comment') {
      if (!state.user) { promptLogin('留言互動'); return; }
      section.querySelector('input')?.focus();
      return;
    }
    if (action === 'report') {
      if (!state.user) { promptLogin('檢舉內容'); return; }
      reportDialog(kind, id, current);
      return;
    }
    if ((action === 'like' || action === 'delete' || action === 'block') && !state.user) {
      promptLogin(action === 'like' ? '讚好動態' : '管理互動');
      return;
    }
    button.disabled = true;
    try {
      if (action === 'like') {
        const liked = button.getAttribute('aria-pressed') === 'true';
        await rpc(sb, 'set_like', { ...targetArgs(section), p_liked: !liked });
        await refreshDiscussion(current, section);
      } else if (action === 'more-comments') {
        const args = targetArgs(section);
        const previous = current.expanded.get(section) || [];
        const next = await rpc(sb, 'comments_page', { ...args, p_offset: previous.length });
        if (!section.isConnected || !isCurrent(current)) return;
        current.expanded.set(section, [...previous, ...next]);
        await refreshDiscussion(current, section);
      } else if (action === 'delete' || action === 'block') {
        const confirmed = action === 'delete'
          ? confirm(kind === 'comment' ? '確定刪除呢條留言？' : '確定刪除呢篇動態？')
          : confirm('封鎖後，你同呢位釣友喺釣港圈將睇唔到對方嘅內容。確定封鎖？');
        if (!confirmed) return;
        await rpc(sb, 'moderate', { p_action: action, p_kind: kind, p_id: id });
        if (action === 'delete' && kind === 'post' && state.user?.id === current.user) {
          shared.clear();
          pendingShares.clear();
          if (state.view === 'my') updateShareButtons(document.getElementById('view-my'));
        }
        if (!isCurrent(current)) return;
        if (action === 'delete' && section) await refreshDiscussion(current, section, true);
        else if (action === 'delete') {
          button.closest('.com-post').remove();
          updateFeedState(current);
        } else {
          state.lbCache = {};
          closeCommunityPanel();
          loadScreen(current);
        }
        showToast(action === 'delete' ? '已刪除' : '已封鎖',
          document.querySelector('.com-community-panel[open]') || undefined);
      }
    } catch (error) {
      showToast(errorMessage(error, '暫時未能完成，請再試。'),
        document.querySelector('.com-community-panel[open]') || undefined);
    } finally {
      button.disabled = false;
    }
  }

  function notifyTextLimit(field) {
    if (isAdminUser()) return;
    const now = performance.now();
    if (now - (lastLimitToast.get(field) ?? -Infinity) < 2000) return;
    lastLimitToast.set(field, now);
    showToast(`已達 ${textLimit} 字上限`, field.closest('.com-share-dialog') || field.parentElement);
  }

  function syncTextCount(field, notify = false) {
    const characters = Array.from(field.value);
    const count = field.parentElement.querySelector('.com-count');
    if (isAdminUser()) {
      if (count) {
        count.textContent = `${characters.length}字`;
        count.classList.remove('com-at-limit');
      }
      return;
    }
    if (characters.length > textLimit) {
      const { selectionStart, selectionEnd } = field;
      field.value = characters.slice(0, textLimit).join('');
      field.setSelectionRange(selectionStart, selectionEnd);
    }
    const atLimit = characters.length >= textLimit;
    if (count) {
      count.textContent = `${Math.min(characters.length, textLimit)}/${textLimit}`;
      count.classList.toggle('com-at-limit', atLimit);
    }
    if (atLimit && notify) notifyTextLimit(field);
  }

  function handleTextLimit(event) {
    const field = event.target;
    if (!field.matches?.('[data-com-limit]')) return;
    if (event.type === 'compositionstart') {
      composing.add(field);
      return;
    }
    if (event.type === 'compositionend') composing.delete(field);
    if (event.isComposing || composing.has(field)) return;
    if (event.type === 'beforeinput') {
      if (!isAdminUser() && event.cancelable && event.inputType?.startsWith('insert') && field.selectionStart === field.selectionEnd
        && Array.from(field.value).length >= textLimit) {
        event.preventDefault();
        notifyTextLimit(field);
      }
      return;
    }
    syncTextCount(field, true);
  }

  for (const type of ['beforeinput', 'input', 'compositionstart', 'compositionend']) {
    document.addEventListener(type, handleTextLimit);
  }

  function validText(value, status) {
    status.textContent = '';
    if (isAdminUser() || Array.from(value).length <= textLimit) return true;
    status.textContent = errors.COMMUNITY_TOO_LONG;
    return false;
  }

  async function submitComment(event, current) {
    const form = event.target.closest('.com-comment-form');
    if (!form) return;
    event.preventDefault();
    if (!state.user) {
      if (typeof window.promptGuestLogin === 'function') window.promptGuestLogin('留言互動');
      return;
    }
    const text = form.elements.body.value.trim();
    const status = form.querySelector('.com-error');
    const button = form.querySelector('button');
    if (!text || button.disabled || !validText(text, status)) return;
    button.disabled = true;
    try {
      const section = form.closest('.com-discussion');
      await rpc(sb, 'add_comment', { ...targetArgs(section), p_body: text });
      form.elements.body.value = '';
      syncTextCount(form.elements.body);
      await refreshDiscussion(current, section, true);
      window.pushLib?.promptIfEligible?.('community_comment');
    } catch (error) {
      status.textContent = errorMessage(error, '留言未能送出，請再試。');
    } finally {
      button.disabled = false;
    }
  }

  function fitDialogViewport(panel) {
    const viewport = window.visualViewport;
    const initialHeight = viewport?.height || window.innerHeight;
    const update = () => {
      const height = viewport?.height || window.innerHeight;
      panel.style.setProperty('--com-viewport-height', `${height}px`);
      panel.style.setProperty('--com-viewport-top', `${viewport?.offsetTop || 0}px`);
      panel.classList.toggle('com-viewport-reduced', height < initialHeight - 100);
    };
    viewport?.addEventListener('resize', update);
    viewport?.addEventListener('scroll', update);
    window.addEventListener('resize', update);
    panel.addEventListener('close', () => {
      viewport?.removeEventListener('resize', update);
      viewport?.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    }, {once: true});
    update();
  }

  let restoreCommunityScroll;

  function closeCommunityPanel() {
    const panel = document.querySelector('.com-community-panel');
    if (panel) {
      panel.close();
      panel.remove();
    }
    restoreCommunityScroll?.();
  }

  function communityPanel(current, title, html) {
    closeCommunityPanel();
    const panel = document.createElement('dialog');
    panel.className = 'com-dialog com-share-dialog com-community-panel';
    panel.autofocus = true;
    panel.setAttribute('aria-labelledby', 'com-community-panel-title');
    panel.innerHTML = `<div class="com-panel-header">
      <h2 id="com-community-panel-title">${esc(title)}</h2>
      <button class="btn btn-outline" type="button">關閉</button>
    </div><div class="com-dialog-body">${html}</div>`;
    panel.querySelector('button').onclick = closeCommunityPanel;
    panel.addEventListener('cancel', event => {
      event.preventDefault();
      closeCommunityPanel();
    });
    panel.onclick = event => {
      if (event.target !== panel) return;
      const bounds = panel.getBoundingClientRect();
      if (event.clientX < bounds.left || event.clientX >= bounds.right ||
          event.clientY < bounds.top || event.clientY >= bounds.bottom) closeCommunityPanel();
    };
    const main = document.getElementById('main');
    const mainScroll = main.scrollTop;
    const { scrollX, scrollY } = window;
    const body = document.body;
    const restore = () => {
      if (restoreCommunityScroll !== restore) return;
      restoreCommunityScroll = undefined;
      body.classList.remove('com-panel-open');
      body.style.removeProperty('--com-panel-scroll-top');
      main.scrollTop = mainScroll;
      window.scrollTo(scrollX, scrollY);
    };
    restoreCommunityScroll = restore;
    body.style.setProperty('--com-panel-scroll-top', `${-scrollY}px`);
    body.classList.add('com-panel-open');
    panel.addEventListener('close', () => {
      restore();
      panel.remove();
    }, {once: true});
    (current?.body?.parentElement || document.body).append(panel);
    fitDialogViewport(panel);
    panel.tabIndex = -1;
    panel.showModal();
    panel.focus({preventScroll: true});
    return panel;
  }

  function postDiscussion(current, id) {
    return current.body.querySelector(`.com-post[data-post-id="${CSS.escape(id)}"] > .com-discussion`);
  }

  async function openPostComments(current, card) {
    if (document.querySelector('.com-community-panel[open]')) return;
    const panel = communityPanel(current, '留言',
      `<div class="com-discussion" data-kind="post" data-id="${esc(card.dataset.id)}">${empty('載入中…')}</div>`);
    const section = panel.querySelector('.com-discussion');
    panel.addEventListener('close', () => {
      current.expanded.delete(section);
      if (isCurrent(current) && card.isConnected) refreshDiscussion(current, card).catch(() => {});
    }, {once: true});
    try {
      const args = targetArgs(section);
      const [discussion, comments] = await Promise.all([
        rpc(sb, 'discussion', args), rpc(sb, 'comments_page', args)
      ]);
      if (!isCurrent(current) || !panel.open) return;
      if (!discussion) {
        section.innerHTML = empty('呢篇動態暫時睇唔到');
        return;
      }
      current.expanded.set(section, comments);
      repaintDiscussion(current, section, discussion);
    } catch (error) {
      if (panel.open) section.innerHTML = empty('暫時載入唔到留言');
    }
  }

  async function refreshGlobalBell() {
    const bell = document.getElementById('global-notification-bell');
    if (!bell) return;
    if (typeof sb === 'undefined' || !sb || typeof state === 'undefined' || !state.user || (typeof tutorialOn === 'function' && tutorialOn())) {
      bell.hidden = true;
      return;
    }
    try {
      const count = await rpc(sb, 'notification_count');
      if (!Number.isInteger(count) || count < 0) return;
      bell.hidden = false;
      const oldBadge = bell.querySelector('.com-notification-badge');
      if (count > 0) {
        const label = count > 99 ? '99+' : String(count);
        if (oldBadge) oldBadge.textContent = label;
        else bell.insertAdjacentHTML('beforeend', `<span class="com-notification-badge">${label}</span>`);
      } else if (oldBadge) {
        oldBadge.remove();
      }
      bell.onclick = () => openNotifications(screen, bell);
    } catch (error) {
      // Notifications are optional until the migration is applied.
    }
  }

  async function loadNotificationBell() {
    return refreshGlobalBell();
  }

  async function openNotifications(current, bell) {
    if (document.querySelector('dialog[open]')) return;
    if (typeof sb === 'undefined' || !sb) return;
    bell.disabled = true;
    try {
      const data = await rpc(sb, 'notifications');
      if (!bell.isConnected || document.querySelector('dialog[open]')) return;
      await rpc(sb, 'notifications_read');
      if (!bell.isConnected) return;
      bell.querySelector('.com-notification-badge')?.remove();
      if (document.querySelector('dialog[open]')) return;
      const items = Array.isArray(data) ? data : [];
      const boardLabels = { biggest: '重量王者', quantity: '數量王者', species: '品種王者' };
      const formatNotification = item => {
        const body = Array.from(item.body || '');
        const meta = String(item.carpool_meta || '');
        if (item.kind === 'lb_approved') {
          return {
            tone: 'gold',
            badge: '排行榜通過',
            subject: item.lb_meta ? `【${item.lb_meta}】` : '魚獲成績',
            detail: '已通過排行榜審核！'
          };
        }
        if (item.kind === 'comment') {
          return {
            tone: 'social',
            badge: '新留言',
            subject: item.actor_name,
            detail: `留言：${body.slice(0, 20).join('')}${body.length > 20 ? '…' : ''}`
          };
        }
        if (item.kind === 'lb_like') {
          return {
            tone: 'social',
            badge: '排行榜讚好',
            subject: item.actor_name,
            detail: `讚好咗你嘅${boardLabels[item.lb_board] ? '「' + boardLabels[item.lb_board] + '」' : '排行榜'}成績`
          };
        }
        if (item.kind === 'carpool_boat_status') {
          const splitIdx = meta.indexOf('：');
          const subject = splitIdx > 0 ? meta.slice(0, splitIdx) : '船家檔期回覆';
          const detail = splitIdx > 0 ? meta.slice(splitIdx + 1) : (meta || '請查看拼船團');
          const isFull = /已滿|暫未有船/.test(meta);
          const isAvail = /有期/.test(meta) && !isFull;
          return {
            tone: isAvail ? 'avail' : (isFull ? 'danger' : 'info'),
            badge: isAvail ? '✓ 船家回覆 · 當日有期' : (isFull ? '船家回覆 · 當日已滿' : '船家檔期回覆'),
            subject,
            detail
          };
        }
        if (item.kind === 'carpool_boat_inquiry') {
          return {
            tone: 'info',
            badge: '新夾船查詢',
            subject: item.actor_name,
            detail: `正夾你嘅船：${meta || '請確認檔期'}`
          };
        }
        if (item.kind === 'carpool_request') {
          return {
            tone: 'info',
            badge: '拼船新申請',
            subject: item.actor_name,
            detail: `申請加入拼船：${meta || '拼船團'}`
          };
        }
        if (item.kind === 'carpool_confirmed') {
          return {
            tone: 'avail',
            badge: '✓ 已確認留位',
            subject: meta || '拼船團',
            detail: '團長已確認你嘅拼船位，現可查看 WhatsApp'
          };
        }
        if (item.kind === 'carpool_declined') {
          return {
            tone: 'muted',
            badge: '申請未獲確認',
            subject: meta || '拼船團',
            detail: '拼船申請未獲確認'
          };
        }
        if (item.kind === 'carpool_cancelled') {
          return {
            tone: 'danger',
            badge: '拼船取消',
            subject: meta || '拼船團',
            detail: '拼船團異動／取消'
          };
        }
        if (item.kind === 'carpool_withdrawn') {
          return {
            tone: 'muted',
            badge: '團員退出',
            subject: item.actor_name,
            detail: `退出／撤回拼船：${meta || '拼船團'}`
          };
        }
        if (item.kind === 'carpool_reminder') {
          return {
            tone: 'warn',
            badge: '出發集合提醒',
            subject: '',
            detail: meta || '拼船團'
          };
        }
        if (item.kind === 'carpool_reschedule') {
          return {
            tone: 'danger',
            badge: '改期／天氣通知',
            subject: '',
            detail: meta || '拼船團'
          };
        }
        return {
          tone: 'social',
          badge: '動態讚好',
          subject: item.actor_name,
          detail: '讚好咗你嘅動態'
        };
      };
      const html = items.length ? `<ul class="com-notifications">${items.map(item => {
        const nt = formatNotification(item);
        return `<li><button class="btn btn-outline com-nt-item com-nt-${nt.tone}" type="button">
          <div class="com-nt-top">
            <span class="com-nt-badge">${esc(nt.badge)}</span>
            <time datetime="${esc(item.created_at)}">${relativeTime(item.created_at)}</time>
          </div>
          <p class="com-nt-body">${nt.subject ? `<strong class="com-nt-subject">${esc(nt.subject)}</strong> ` : ''}<span class="com-nt-detail">${esc(nt.detail)}</span></p>
        </button></li>`;
      }).join('')}</ul>` : empty('暫時未有通知');
      const panel = communityPanel(current, '通知', html);
      window.pushLib?.mountBellBanner?.(panel);
      panel.querySelectorAll('.com-notifications button').forEach((button, index) => {
        button.onclick = () => {
          closeCommunityPanel();
          revealNotification(items[index]);
        };
      });
    } catch (error) {
      showToast('暫時載入唔到通知');
    } finally {
      bell.disabled = false;
    }
  }

  async function revealNotification(item) {
    if (!item) return;
    if (String(item.kind || '').startsWith('carpool_')) {
      openCarpool(item.carpool_id || null, null, 'mine');
      return;
    }
    if (item.kind === 'lb_like' || item.kind === 'lb_approved') {
      if (typeof state !== 'undefined') state.lbType = item.lb_board || 'biggest';
      if (typeof switchView === 'function' && !document.getElementById('view-community')?.classList.contains('active')) {
        switchView('community', { communityTab: 'leaderboard' });
      } else {
        changeTab('leaderboard', null, true);
      }
      return;
    }
    if (typeof switchView === 'function' && !document.getElementById('view-community')?.classList.contains('active')) {
      tab = 'feed';
      switchView('community');
    }
    const loading = changeTab('feed', null, true);
    const current = screen;
    const request = current?.load;
    await loading;
    if (!current || !isCurrent(current) || current.load !== request) return;
    const card = postDiscussion(current, item.post_id);
    if (!card) {
      showToast('呢篇動態暫時睇唔到');
      return;
    }
    card.parentElement.scrollIntoView({block: 'start'});
    if (item.kind === 'comment') openPostComments(current, card);
  }

  function dialog(title, body, submitLabel, onSubmit, share = false) {
    let panel = document.getElementById('com-dialog');
    if (!panel) {
      panel = document.createElement('dialog');
      panel.id = 'com-dialog';
      panel.className = 'ui-glass-card com-dialog';
      panel.setAttribute('aria-labelledby', 'com-dialog-title');
      document.body.append(panel);
    }
    panel.classList.toggle('com-share-dialog', share);
    panel.innerHTML = `<form><h2 id="com-dialog-title"${share ? ' tabindex="-1" autofocus' : ''}>${title}</h2>
      <div class="com-dialog-body">${body}<p class="com-error" role="alert"></p></div><div class="com-dialog-actions">
      <button type="button" class="btn btn-outline">取消</button>
      <button type="submit" class="btn btn-primary">${submitLabel}</button></div></form>`;
    const form = panel.querySelector('form');
    form.querySelector('[type="button"]').onclick = () => panel.close();
    if (share) {
      form.querySelector('.com-dialog-actions').onpointerdown = event => {
        // Keep the preview from growing between pressing and releasing an action.
        if (document.activeElement === form.elements.caption) event.preventDefault();
      };
    }
    form.onsubmit = async event => {
      event.preventDefault();
      const status = form.querySelector('.com-error');
      const button = form.querySelector('[type="submit"]');
      if (button.disabled) return;
      button.disabled = true;
      try {
        if (await onSubmit(form, status) && panel.firstElementChild === form) panel.close();
      } catch (error) {
        status.textContent = errorMessage(error, '暫時未能完成，請再試。');
      } finally {
        button.disabled = false;
      }
    };
    if (share) fitDialogViewport(panel);
    panel.showModal();
  }

  function reportDialog(kind, id, current) {
    dialog('檢舉內容', '<label>檢舉原因<select name="reason">' + Object.entries(reasons).map(([key, reason]) =>
      `<option value="${key}">${reason}</option>`).join('') + '</select></label>', '送出檢舉', async form => {
      if (!isCurrent(current)) return false;
      await rpc(sb, 'moderate', { p_action: 'report', p_kind: kind, p_id: id, p_reason: form.elements.reason.value });
      showToast('已送出檢舉', document.querySelector('.com-community-panel[open]') || undefined);
      return true;
    });
  }

  function resetShareCache(user) {
    if (user === sharedUser) return;
    sharedUser = user;
    shared.clear();
    pendingShares.clear();
  }

  function shareButton(catchItem) {
    if (!catchItem.isMine || catchItem.imported) return '';
    return `<button type="button" class="catch-tag" data-com-share="${esc(catchItem.id)}">分享到釣港圈</button>`;
  }

  function paintShareButtons(view) {
    view.querySelectorAll('[data-com-share]').forEach(button => {
      const already = shared.get(button.dataset.comShare) === true;
      button.textContent = already ? '✓ 已發佈' : '分享到釣港圈';
      button.classList.toggle('catch-shared', already);
    });
  }

  function updateShareButtons(view) {
    const user = state.user?.id;
    resetShareCache(user);
    paintShareButtons(view);
    if (!sb || !user) return;
    const ids = [...new Set(Array.from(view.querySelectorAll('[data-com-share]'), button => button.dataset.comShare))]
      .filter(id => uuid.test(id) && !shared.has(id) && !pendingShares.has(id));
    for (let start = 0; start < ids.length; start += 100) {
      const batch = ids.slice(start, start + 100);
      const request = rpc(sb, 'shared_catches', { p_ids: batch }).then(list => {
        if (sharedUser !== user) return;
        const publishedIds = new Set(list || []);
        for (const id of batch) {
          if (pendingShares.get(id) === request) shared.set(id, publishedIds.has(id));
        }
        paintShareButtons(view);
      }).catch(() => {}).finally(() => {
        for (const id of batch) {
          if (pendingShares.get(id) === request) pendingShares.delete(id);
        }
      });
      for (const id of batch) pendingShares.set(id, request);
    }
  }

  async function openShare(button) {
    if (!state.user || !sb) { renderLoginScreen(); return; }
    const user = state.user.id;
    const id = button.dataset.comShare;
    await pendingShares.get(id);
    if (state.user?.id !== user || !button.isConnected || state.view !== 'my' || document.getElementById('com-dialog')?.open) return;
    const item = state.catches.find(catchItem => String(catchItem.id) === id);
    if (shared.get(id)) {
      switchView('community', {communityCatchPhoto: item?.photoUrl || ''});
      return;
    }
    if (!item?.isMine || item.unsynced || !uuid.test(id) || !item.photoUrl) {
      showToast('魚獲有相片同已同步後先可以分享到釣港圈。');
      return;
    }
    const preview = { species: item.species, weight_kg: item.weight, public_area: publicSpot(item) };
    dialog('分享到釣港圈', `<div class="com-share-preview">
        ${picture(item.photoUrl, item.species, 'com-photo')}
        <p><strong>${catchDetails(preview)}</strong></p>
      </div>
      <label for="com-caption">一句介紹（可選，最多 ${textLimit} 字）</label>
      <div class="com-text-field">
        <textarea id="com-caption" name="caption" rows="2" data-com-limit></textarea>${textCounter}
      </div>`,
    '發佈', async (form, status) => {
      const caption = form.elements.caption.value.trim();
      if (state.user?.id !== user || !validText(caption, status)) return false;
      const published = await rpc(sb, 'publish', { p_catch: id, p_caption: caption || null });
      if (state.user?.id === user) {
        pendingShares.delete(id);
        shared.set(id, true);
        paintShareButtons(document.getElementById('view-my'));
        showToast(published ? '已分享到釣港圈' : '呢條魚獲已發佈到釣港圈');
      }
      return true;
    }, true);
  }

  document.addEventListener('click', event => {
    const button = event.target.closest?.('[data-com-share]');
    if (button && !button.disabled) openShare(button);
  });

  const adminButton = (action, text, id = '', kind = '') => `<button type="button" class="btn"
    data-com-admin="${action}" data-id="${esc(id)}" data-kind="${kind}">${text}</button>`;

  function adminComments(kind, id) {
    return `<details data-admin-comments data-id="${esc(id)}" data-kind="${kind}"><summary>管理留言</summary><div></div></details>`;
  }

  function adminRow(item, type) {
    const report = type === 'report';
    const kind = report ? item.kind : 'post';
    const deleteId = report ? item.target_id : item.id;
    const content = report ? item.content : [item.species, item.public_area, item.caption].filter(Boolean).join(' · ');
    const photos = item.photo_url ? [item.photo_url] : item.photoUrls || [];
    return `<div class="card">
      <p><strong>${report ? (kind === 'post' ? '動態檢舉' : '留言檢舉') + ' · ' + esc(reasons[item.reason]) : '動態'}</strong>
        · ${formatDate(item.created_at)}${item.deleted_at ? ' · 已刪除' : ''}</p>
      <p>${esc(content)}</p>${postTags(item.tags || [])}
      ${photos.map(url => picture(url, '動態相片', 'com-admin-photo', item.photo_url ? 'lazy' : 'eager')).join('')}
      <div class="row">${item.deleted_at ? '' : adminButton('delete', kind === 'post' ? '刪除動態' : '刪除留言', deleteId, kind)}
        ${report ? adminButton('dismiss', '駁回檢舉', item.id, 'report') : ''}</div>
      ${report ? '' : adminComments('post', item.id)}</div>`;
  }

  function questionRow(qa = {}) {
    return `<fieldset class="card"><legend>訪問 Q&amp;A</legend>
      <label class="f">問題<input type="text" name="question" value="${esc(qa.question)}" required></label>
      <label class="f">答案<textarea name="answer" rows="2" required>${esc(qa.answer)}</textarea></label>
      ${adminButton('remove-qa', '移除呢組問答')}</fieldset>`;
  }

  function storyForm(story = {}, cover) {
    const text = (name, label, attrs = '') => `<label class="f">${label}<input name="${name}" value="${esc(story[name])}" ${attrs}></label>`;
    const textarea = (name, label, attrs = '') => `<label class="f">${label}<textarea name="${name}" rows="3" ${attrs}>${esc(story[name])}</textarea></label>`;
    const options = (list, value) => list.map(label =>
      `<option value="${label}" ${value === label ? 'selected' : ''}>${label}</option>`).join('');
    const jin = story.weight_kg == null ? '' : Number(window.weightLib.fromKg(story.weight_kg, 'jin').toFixed(3));
    return `<form class="card" data-admin-story data-id="${esc(story.id)}" data-cover="${esc(story.cover_path)}">
      <h2>${story.id ? '編輯釣友故事' : '新增釣友故事'}</h2>
      ${text('title', '標題', 'required maxlength="120"')}
      <label class="f">分類<select name="category">${options(categories, story.category)}</select></label>
      ${text('author_nickname', '作者暱稱', 'required maxlength="50"')}
      ${picture(cover, '目前封面', 'com-admin-photo')}
      <label class="f">封面相片（JPEG、PNG 或 WebP）<input name="cover" type="file" accept="image/jpeg,image/png,image/webp"></label>
      ${textarea('pull_quote', '引言')}${textarea('body', '正文', 'required')}
      <fieldset><legend>這次釣魚資料</legend>
        ${text('species', '魚種')}
        <label class="f">重量（斤）<input type="number" name="weight_jin" min="0" step="any" value="${jin}"></label>
        <label class="f">大概地區<select name="public_area">${options(storyAreas, story.public_area)}</select></label>
        ${text('method', '釣法')}</fieldset>
      <div data-admin-qa>${(story.qa || []).map(questionRow).join('')}</div>
      <div class="row">${adminButton('add-qa', '新增問答')}</div>
      <p><label><input type="checkbox" name="is_featured" ${story.is_featured ? 'checked' : ''}>本週精選</label></p>
      <p role="alert" data-admin-error></p>
      <div class="row"><button class="btn" type="submit" name="publish" value="0">儲存草稿</button>
        <button class="btn pri" type="submit" name="publish" value="1">${story.is_published ? '更新已發佈故事' : '發佈故事'}</button></div></form>`;
  }

  async function uploadCover(db, file, existingPath) {
    if (!file.size) return existingPath || null;
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) throw new Error('COMMUNITY_COVER_MISSING');
    const bitmap = await createImageBitmap(file);
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 1280 / Math.max(bitmap.width, bitmap.height));
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const photo = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.82));
    if (!photo) throw new Error('COMMUNITY_COVER_MISSING');
    const path = crypto.randomUUID() + '.jpg';
    const { error } = await db.storage.from(coverBucket).upload(path, photo, { cacheControl: '31536000', contentType: 'image/jpeg' });
    if (error) throw error;
    return path;
  }

  async function admin({ db, main, header, active, ask, toast }, postOffset = 0) {
    const options = { db, main, header, active, ask, toast };
    const { reports, stories, posts } = await rpc(db, 'admin_page', { p_post_offset: postOffset });
    if (!active()) return;
    await signPostPhotos(db, [...posts, ...reports]);
    if (!active()) return;
    main.innerHTML = header + '<section class="card"><h2>待處理檢舉</h2>' +
      (reports.map(report => adminRow(report, 'report')).join('') || '<p>暫時未有待處理檢舉</p>') +
      '</section><section class="card"><h2>釣友故事</h2>' + adminButton('edit', '新增故事') +
      stories.map(story => `<div class="card"><strong>${esc(story.title)}</strong>
        <p>${esc(story.category)} · ${story.is_published ? '已發佈' : '草稿／已下架'}${story.is_featured ? ' · 精選' : ''}</p>
        <div class="row">${adminButton('edit', '編輯故事', story.id)}
        ${story.is_published ? adminButton('unpublish', '下架故事', story.id) : ''}</div>
        ${adminComments('story', story.id)}</div>`).join('') +
      '</section><div data-admin-editor></div><section class="card"><h2>動態管理</h2>' +
      (posts.map(post => adminRow(post, 'post')).join('') || '<p>暫時未有動態</p>') +
      (postOffset > 0 ? adminButton('posts', '上一頁', String(postOffset - 30)) : '') +
      (posts.length === 30 ? adminButton('posts', '下一頁', String(postOffset + 30)) : '') + '</section>';
    main.querySelectorAll('[data-admin-comments]').forEach(details => {
      details.addEventListener('toggle', () => {
        if (details.open) loadAdminComments(db, details);
      });
    });
    const editor = main.querySelector('[data-admin-editor]');

    main.addEventListener('click', async event => {
      const button = event.target.closest('[data-com-admin]');
      if (!button || button.disabled || !editor.isConnected) return;
      const { comAdmin: action, id, kind } = button.dataset;
      button.disabled = true;
      try {
        if (action === 'edit') {
          const story = stories.find(item => item.id === id);
          const covers = story ? await getCovers(db, [story]) : new Map();
          if (!editor.isConnected) return;
          editor.innerHTML = storyForm(story, covers.get(story?.cover_path));
          editor.scrollIntoView();
          editor.querySelector('[name="title"]').focus();
        } else if (action === 'add-qa') {
          editor.querySelector('[data-admin-qa]').insertAdjacentHTML('beforeend', questionRow());
        } else if (action === 'remove-qa') {
          button.closest('fieldset').remove();
        } else if (action === 'posts') {
          await admin(options, Number(id));
        } else if (action === 'more-admin-comments') {
          await loadAdminComments(db, button.closest('details'), Number(id));
        } else if (action === 'unpublish' || action === 'delete' || action === 'dismiss') {
          const title = { unpublish: '下架故事', delete: '刪除內容', dismiss: '駁回檢舉' }[action];
          if (!await ask({ title, ok: '確認', danger: true })) return;
          if (action === 'unpublish') await rpc(db, 'admin_unpublish', { p_id: id });
          else await rpc(db, 'moderate', { p_action: action, p_kind: kind, p_id: id });
          toast('已' + title);
          const details = button.closest('[data-admin-comments]');
          if (details) await loadAdminComments(db, details);
          else await admin(options, postOffset);
        }
      } catch (error) {
        toast(errorMessage(error, '暫時未能完成，請再試。'));
      } finally {
        button.disabled = false;
      }
    }, { signal: adminEvents() });

    editor.onsubmit = async event => {
      event.preventDefault();
      const form = event.target;
      const values = new FormData(form);
      const fields = Object.fromEntries(['title', 'category', 'author_nickname', 'pull_quote', 'body',
        'species', 'public_area', 'method'].map(key => [key, values.get(key)]));
      const status = form.querySelector('[data-admin-error]');
      const buttons = form.querySelectorAll('button');
      buttons.forEach(button => { button.disabled = true; });
      status.textContent = '';
      let newCover;
      try {
        newCover = await uploadCover(db, values.get('cover'), form.dataset.cover);
        await rpc(db, 'admin_story_save', {
          p_id: form.dataset.id || null,
          p_story: {
            ...fields, cover_path: newCover, is_featured: values.has('is_featured'), is_published: event.submitter?.value === '1',
            weight_kg: values.get('weight_jin') === '' ? null : window.weightLib.toKg(values.get('weight_jin'), 'jin'),
            qa: Array.from(form.querySelectorAll('[data-admin-qa] fieldset'), row => ({
              question: row.querySelector('[name="question"]').value, answer: row.querySelector('[name="answer"]').value
            }))
          }
        });
        toast(event.submitter?.value === '1' ? '故事已發佈' : '草稿已儲存');
      } catch (error) {
        // Keep an uploaded file available if a transient save error is retried.
        if (newCover) {
          form.dataset.cover = newCover;
          form.elements.cover.value = '';
        }
        status.textContent = errorMessage(error, '故事未能儲存，請再試。');
        buttons.forEach(button => { button.disabled = false; });
        return;
      }
      try {
        await admin(options, postOffset);
      } catch (error) {
        status.textContent = '故事已儲存，請重新載入社群管理。';
      }
    };
  }

  let adminController;
  function adminEvents() {
    adminController?.abort();
    adminController = new AbortController();
    return adminController.signal;
  }

  async function loadAdminComments(db, details, offset = 0) {
    const slot = details.lastElementChild;
    try {
      const comments = await rpc(db, 'comments_page', {
        p_kind: details.dataset.kind, p_id: details.dataset.id, p_offset: offset, p_admin: true
      });
      slot.innerHTML = comments.map(comment => `<p><strong>${esc(comment.name)}</strong> ${esc(comment.body)}
        ${adminButton('delete', '刪除留言', comment.id, 'comment')}</p>`).join('') || '<p>暫時未有留言</p>';
      if (offset > 0) slot.insertAdjacentHTML('beforeend', adminButton('more-admin-comments', '上一頁', String(offset - 30)));
      if (comments.length === 30) slot.insertAdjacentHTML('beforeend', adminButton('more-admin-comments', '下一頁', String(offset + 30)));
    } catch (error) {
      slot.textContent = '載入留言失敗';
    }
  }

  window.community = { navigate, render, openCarpool, leaderboardActive, shareButton, updateShareButtons, admin, avatarHtml, avatarChoices, updateAvatar, refreshGlobalBell, isBuiltinAvatar: value => Object.hasOwn(avatars, value) };
})();
