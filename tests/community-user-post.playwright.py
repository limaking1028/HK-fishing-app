"""Offline acceptance for the community composer on a 390×844 viewport."""
from functools import partial
from http.server import ThreadingHTTPServer
from io import BytesIO
from pathlib import Path
import os
import re
import runpy
from threading import Thread

from PIL import Image
from playwright.sync_api import expect, sync_playwright

V1 = runpy.run_path(str(Path(__file__).with_name('community-v1.playwright.py')))
CATCH_ID = V1['CATCH_ID']
FIXTURE = r"""catchId => {
  const original = sb.rpc;
  const originalFrom = sb.from;
  state.user.avatar = '釣';
  window.avatarWrites = [];
  sb.from = table => {
    const query = originalFrom(table);
    if (table === 'users') query.update = values => ({
      eq: (key, id) => {
        if (key !== 'id' || id !== state.user.id) throw Error('Unexpected avatar account');
        return {select: () => ({single: async () => {
          avatarWrites.push(values);
          return {data: values};
        }})};
      }
    });
    return query;
  };
  state.catches = [{
    id: catchId, userId: state.user.id, isMine: true, species: '黃腳鱲', weight: 0.7257, length: 23,
    spot: '示範私人街名', spotArea: '西貢', latitude: 22.25, longitude: 114.15, notes: '示範私人備註'
  }];
  state.catches.push(
    {...state.catches[0], id: crypto.randomUUID(), species: '示範測試魚獲', isTest: true},
    {...state.catches[0], id: crypto.randomUUID(), species: '示範排除魚獲', adminExcluded: true}
  );
  const posts = [{
    id: 'demo-legacy', name: '示範舊釣友', avatar: '🎣', created_at: new Date().toISOString(),
    category: '釣具分享', caption: '示範舊文'.repeat(15), public_area: '西貢'
  }];
  window.postWrites = [];
  window.photoWrites = [];
  window.feedCalls = [];
  window.seedPrivatePosts = () => {
    for (let i = 0; i < 20; i++) posts.unshift({
      id: 'demo-private-' + i, name: '示範釣友', created_at: new Date().toISOString(), mine: true,
      category: '釣魚日常', caption: '示範私人帖', only_me: true
    });
  };
  window.signedBatches = [];
  sb.storage = {from: bucket => {
    if (bucket !== 'community-post-photos') throw Error('Unexpected bucket');
    return {
      upload: async (path, file, options) => {
        const expectedPath = new RegExp('^' + state.user.id + '/[0-9a-f-]{36}_[0-9a-f-]{36}[.]jpg$');
        if (!expectedPath.test(path) || options.upsert || options.contentType !== 'image/jpeg' || file.type !== 'image/jpeg')
          throw Error('Unexpected upload');
        if (window.missingBucket) return {error: {statusCode: '404', message: 'Bucket not found'}};
        const bitmap = await createImageBitmap(file);
        photoWrites.push({path, width: bitmap.width});
        bitmap.close();
        if (window.startTutorialOnUpload) state.tutorial.on = true;
        return {data: {path}};
      },
      createSignedUrls: async (paths, seconds) => {
        signedBatches.push({paths, seconds});
        return {data: paths.map(path => ({path, signedUrl:'/photos/黃腳鱲.webp'}))};
      }
    };
  }};
  sb.rpc = async (name, args = {}) => {
    if (name === 'community_feed') {
      feedCalls.push(args);
      const feed = posts.filter(post => args.p_mine ? post.mine : !post.only_me);
      const start = args.p_before_id ? feed.findIndex(post => post.id === args.p_before_id) + 1 : 0;
      return {data: feed.slice(start, start + 20)};
    }
    if (name === 'community_publish_user_post') {
      if (window.missingPublishRpc) return {status: 404, error: {code: 'PGRST202'}};
      if (window.falsePublishResult) return {data: false};
      if (window.rejectPostLength) return {error: {message: 'COMMUNITY_TOO_LONG'}};
      postWrites.push(args);
      posts.unshift({
        id: args.p_id, avatar: state.user.avatar, name: '示範釣友', created_at: new Date().toISOString(), mine: true,
        category: args.p_category, caption: args.p_body, photo_paths: args.p_photo_paths,
        ...(args.p_catch ? {species:'黃腳鱲', weight_kg:0.7257, length_cm:23} : {}),
        public_area: args.p_area, tags: args.p_tags, only_me: args.p_only_me
      });
      return {data: true};
    }
    if (name === 'community_visible_posts') return {data: args.p_ids};
    return original(name, args);
  };
}"""


def demo_photo(width):
    output = BytesIO()
    colors = ('teal', 'salmon', 'gold', 'steelblue')
    Image.new('RGB', (width, 20), colors[width % len(colors)]).save(output, 'PNG')
    return {'name': f'示範-{width}.png', 'mimeType': 'image/png', 'buffer': output.getvalue()}


def context_menu_blocked(image):
    return image.evaluate("""element => !element.dispatchEvent(
      new MouseEvent('contextmenu', {bubbles: true, cancelable: true})
    )""")


def touch_drag_into_gap(page, source, target):
    start, end = source.bounding_box(), target.bounding_box()
    target_center = {'x': end['x'] + end['width'] / 2, 'y': end['y'] + end['height'] / 2}
    gap = {'x': (start['x'] + end['x'] + end['width']) / 2, 'y': target_center['y']}
    assert page.evaluate("""({x, y}) =>
      document.elementFromPoint(x, y).matches('.com-composer-photos')""", gap)
    session = page.context.new_cdp_session(page)
    for event, points in [
        ('touchStart', [{'x': start['x'] + start['width'] / 2, 'y': target_center['y']}]),
        ('touchMove', [target_center]),
        ('touchMove', [gap]),
        ('touchEnd', []),
    ]:
        session.send('Input.dispatchTouchEvent', {'type': event, 'touchPoints': points})
    session.detach()


def flow(browser, origin):
    console_errors = []
    screenshot_dir = os.environ.get('COMMUNITY_ROUND2_SCREENSHOTS')

    def shot(name):
        if screenshot_dir:
            destination = Path(screenshot_dir)
            destination.mkdir(parents=True, exist_ok=True)
            page.screenshot(path=destination / f'{name}.png')

    def configure(page):
        # Leaflet is outside this flow. Stub its assets together with the CDN client.
        # Remove the two Leaflet integrity hashes from the local test response.
        html = (V1['ROOT'] / 'index.html').read_text()
        html = re.sub(r"('https://unpkg[.]com/leaflet[^']+[.]js'), 'sha256-[^']+'", r"\1", html)
        html = re.sub(r"^\s*leafletStyle[.]integrity = '[^']+';\n", '', html, flags=re.MULTILINE)
        page.route(origin + '/index.html', lambda route: route.fulfill(content_type='text/html; charset=utf-8', body=html))
        page.route('https://**/*', lambda route: route.fulfill(
            status=200, headers={'Access-Control-Allow-Origin': '*'}, body=''))
        page.on('console', lambda message: console_errors.append(message.text) if message.type == 'error' else None)

    page, check = V1['P2']['make_page'](browser, origin, V1['SIZE'], configure=configure)
    page.evaluate(FIXTURE, CATCH_ID)
    nav = page.locator('#bottom-nav')
    nav.get_by_role('button', name='我的').click()
    my = V1['P2']['active_view'](page, 'my')
    account_avatar = my.locator('.my-account-avatar:has(+ .my-account-name)')
    expect(account_avatar).to_have_text('釣')
    my.get_by_role('button', name='設定').click()
    settings = page.locator('#name-modal')
    choices = settings.locator('#settings-avatar-options button')
    expect(choices).to_have_count(8)
    avatar = settings.get_by_role('button', name='船', exact=True)
    page.evaluate('state.tutorial = {...state.tutorial, on: true}')
    avatar.click()
    assert page.evaluate('avatarWrites') == []
    page.evaluate('state.tutorial.on = false')
    avatar.click()
    expect(avatar).to_have_attribute('aria-pressed', 'true')
    assert page.evaluate('avatarWrites') == [{'avatar': 'builtin:boat'}]
    shot('06-avatar-settings')
    settings.get_by_role('button', name='返回').click()
    expect(account_avatar.locator('svg')).to_be_visible()
    shot('05-my-avatar')
    page.locator('#bottom-nav').get_by_role('button', name='社群').click()
    community = V1['P2']['active_view'](page, 'community')
    entry = community.get_by_role('button', name='分享你的釣魚生活...')
    panel = page.get_by_role('dialog')
    expect(entry.locator('.com-avatar svg')).to_be_visible()
    legacy = community.locator('[data-post-id="demo-legacy"]')
    expect(legacy.locator('.com-post-copy p')).to_have_text('示範舊文' * 15)
    expect(legacy.locator('.com-meta')).to_contain_text('西貢')
    expect(legacy.locator('.com-avatar')).to_have_text('🎣')
    entry.click()
    expect(panel.get_by_role('heading', name='發佈動態')).to_be_visible()
    expect(panel.get_by_role('button', name='魚獲分享', exact=True)).to_have_attribute('aria-pressed', 'true')
    expect(panel.get_by_role('group', name='分類').get_by_role('button')).to_have_text(['魚獲分享', '釣魚日常', '釣魚交流'])
    panel.get_by_role('button', name='釣魚交流', exact=True).click()
    expect(panel.get_by_text('釣點')).to_have_count(0)
    expect(panel.get_by_role('switch')).to_have_count(0)
    expect(panel.get_by_text('0 / 50')).to_be_visible()
    field = panel.get_by_role('textbox', name='動態內容')
    field.fill('魚' * 51)
    expect(field).to_have_value('魚' * 50)
    field.evaluate('''field => {
      field.value = '魚'.repeat(50) + '🐟';
      field.dispatchEvent(new InputEvent('input', {bubbles: true, isComposing: true}));
    }''')
    expect(panel.get_by_text('51 / 50')).to_be_visible()
    panel.get_by_role('button', name='預覽', exact=True).click()
    expect(panel.get_by_role('alert')).to_have_text('最多可以寫 50 字。')
    expect(panel.get_by_role('heading', name='發佈動態')).to_be_visible()
    field.fill('示範動態\n記錄今日收穫')
    with page.expect_file_chooser() as chooser:
        panel.get_by_label('新增照片（最多 4 張）').click()
    chooser.value.set_files([demo_photo(21)])
    images = panel.locator('figure img')
    expect(images).to_have_count(1)
    expect(panel.locator('[data-photo-index]')).to_have_count(0)
    assert images.first.evaluate("(image) => getComputedStyle(image).touchAction") == 'auto'
    panel.locator('input[type=file]').set_input_files([demo_photo(i) for i in range(22, 26)])
    expect(panel.locator('figure')).to_have_count(4)
    expect(panel.get_by_text('最多可新增 4 張相片。')).to_be_visible()
    expect(panel.get_by_role('button', name=re.compile('[前後]移相片'))).to_have_count(0)
    expect(panel.get_by_text('拖拉相片可改次序', exact=False)).to_be_visible()
    assert len(panel.locator('.com-composer-photos').evaluate(
        "grid => getComputedStyle(grid).gridTemplateColumns.split(' ')")) == 4
    original = images.evaluate_all('(items) => items.map(item => item.src)')
    assert images.first.evaluate("(image) => getComputedStyle(image).touchAction") == 'none'
    assert context_menu_blocked(images.first)
    shot('01-composer')
    touch_drag_into_gap(page, images.nth(1), images.first)
    expect(images.first).to_have_attribute('src', original[1])
    expect(panel.locator('figure').first.get_by_text('封面')).to_be_visible()
    shot('02-reordered')
    panel.get_by_role('button', name='移除相片 2').click()
    panel.get_by_role('button', name='移除相片 3').click()
    panel.get_by_role('button', name='關聯魚獲').click()
    expect(panel.get_by_role('heading', name='選擇魚獲紀錄')).to_be_visible()
    expect(panel.get_by_role('button', name=re.compile('示範.*魚獲'))).to_have_count(0)
    panel.get_by_role('button', name='黃腳鱲').click()
    panel.get_by_role('button', name='主題標籤').click()
    tags = ['船釣', '岸釣', '釣魚日常', '技巧心得', '其他']
    expect(panel.locator('.com-composer-choices').get_by_role('button')).to_have_text(
        ['#' + tag for tag in tags])
    expect(panel.get_by_role('textbox')).to_have_count(0)
    for tag in tags:
        panel.get_by_role('button', name='#' + tag, exact=True).click()
    expect(panel.locator('[aria-pressed=true]')).to_have_text(['#' + tag for tag in tags])
    panel.get_by_role('button', name='完成').click()
    panel.get_by_role('button', name='公開設定').click()
    expect(panel.get_by_role('button', name='僅好友可見')).to_have_count(0)
    panel.get_by_role('button', name='僅自己可見', exact=True).click()
    panel.get_by_role('button', name='預覽', exact=True).click()
    expect(panel.get_by_text('僅自己可見', exact=True)).to_be_visible()
    expect(panel.get_by_text('釣點')).to_have_count(0)
    assert context_menu_blocked(panel.locator('figure img').first)
    shot('03-preview')
    expect(panel.get_by_text('黃腳鱲', exact=False)).to_contain_text('23 cm')
    expect(panel.get_by_text('示範私人街名')).to_have_count(0)
    expect(panel.locator('figure').first.get_by_text('封面')).to_be_visible()

    # Confirm is independently guarded even if tutorial mode starts after opening the preview.
    page.evaluate('state.tutorial = {...state.tutorial, on: true}')
    panel.get_by_role('button', name='確認發佈').click()
    expect(panel.get_by_role('alert')).to_have_text('而家未能發佈動態。')
    assert page.evaluate('[photoWrites, postWrites]') == [[], []]
    page.evaluate('state.tutorial.on = false; window.missingBucket = true')
    panel.get_by_role('button', name='確認發佈').click()
    expect(panel.get_by_role('alert')).to_have_text('動態發佈服務暫未就緒，請稍後再試。')
    assert page.evaluate('[photoWrites, postWrites]') == [[], []]
    page.evaluate('window.missingBucket = false; window.startTutorialOnUpload = true')
    panel.get_by_role('button', name='確認發佈').click()
    expect(panel.get_by_role('alert')).to_have_text('而家未能發佈動態。')
    assert page.evaluate('[photoWrites.length, postWrites.length]') == [1, 0]
    page.evaluate('state.tutorial.on = false; window.startTutorialOnUpload = false; window.rejectPostLength = true')
    panel.get_by_role('button', name='確認發佈').click()
    expect(panel.get_by_role('alert')).to_have_text('最多可以寫 50 字。')
    page.evaluate('window.rejectPostLength = false')
    panel.get_by_role('button', name='確認發佈').click()
    expect(panel).to_have_count(0)
    post = community.locator('[data-post-id]').first
    expect(post).to_be_visible()
    expect(post.locator('.com-name time')).to_be_visible()
    expect(post.locator('.com-byline .com-avatar svg')).to_be_visible()
    expect(post.locator('.com-post-photos img')).to_have_count(2)
    assert context_menu_blocked(post.locator('.com-post-photos img').first)
    shot('04-published')
    zoom_url = 'https://photo-fixture.invalid/demo.webp'
    page.route(zoom_url, lambda route: route.fulfill(path=V1['ROOT'] / 'photos/黃腳鱲.webp'))
    page.evaluate("url => openPhotoZoom(url, '示範魚獲相', undefined, false, '動態相片', true)", zoom_url)
    zoom = page.locator('#photo-zoom')
    expect(zoom.locator('img')).to_be_visible()
    assert context_menu_blocked(zoom.locator('img'))
    zoom.get_by_role('button', name='關閉').click()
    page.evaluate("showScoreCardSaveFallback('/photos/黃腳鱲.webp')")
    save_fallback = page.get_by_role('dialog', name='儲存成績卡圖片')
    expect(save_fallback.get_by_text('長按下面張圖片', exact=False)).to_be_visible()
    assert not context_menu_blocked(save_fallback.locator('img'))
    save_fallback.get_by_role('button', name='關閉').click()
    expect(post.get_by_text('西貢')).to_have_count(0)
    expect(post.get_by_text('黃腳鱲', exact=False)).to_contain_text('23 cm')
    expect(post.get_by_text('#技巧心得')).to_be_visible()
    writes, photos = page.evaluate('[postWrites, photoWrites]')
    assert len(writes) == 1
    assert [item['width'] for item in photos] == [22, 23]
    assert writes[0] == {
        'p_id': writes[0]['p_id'], 'p_category': '釣魚交流', 'p_body': '示範動態\n記錄今日收穫',
        'p_photo_paths': [item['path'] for item in photos], 'p_catch': CATCH_ID, 'p_area': None,
        'p_tags': tags, 'p_only_me': True
    }
    assert all('/' + writes[0]['p_id'] + '_' in item['path'] for item in photos)
    community.get_by_role('button', name='全部', exact=True).click()
    expect(community.locator('[data-post-id]')).to_have_count(1)
    expect(legacy).to_be_visible()
    assert page.evaluate('feedCalls.map(call => call.p_mine)') == [False, True, False]

    entry.click()
    panel.locator('input[type=file]').set_input_files({
        'name': '示範損壞相片.heic', 'mimeType': 'image/heic', 'buffer': b'invalid image'
    })
    panel.get_by_role('button', name='預覽', exact=True).click()
    panel.get_by_role('button', name='確認發佈').click()
    expect(panel.get_by_role('alert')).to_contain_text('呢張相讀唔到（可能係 HEIC 格式）')
    assert page.evaluate('[photoWrites.length, postWrites.length]') == [2, 1]
    panel.get_by_role('button', name='返回').click()
    panel.get_by_role('button', name='返回').click()

    entry.click()
    panel.get_by_role('textbox', name='動態內容').fill('示範純文字動態')
    panel.get_by_role('button', name='預覽', exact=True).click()
    expect(panel.get_by_text('公開', exact=True)).to_be_visible()
    page.evaluate('window.missingPublishRpc = true')
    panel.get_by_role('button', name='確認發佈').click()
    expect(panel.get_by_role('alert')).to_have_text('動態發佈服務暫未就緒，請稍後再試。')
    page.evaluate('window.missingPublishRpc = false; window.falsePublishResult = true')
    panel.get_by_role('button', name='確認發佈').click()
    expect(panel.get_by_role('alert')).to_have_text('呢項內容暫時未能使用。')
    page.evaluate('window.falsePublishResult = false')
    panel.get_by_role('button', name='確認發佈').click()
    expect(post.get_by_text('示範純文字動態')).to_be_visible()
    assert page.evaluate('[postWrites[1].p_photo_paths, postWrites[1].p_area]') == [[], None]
    page.evaluate('seedPrivatePosts()')
    community.get_by_role('button', name='我的', exact=True).click()
    expect(community.locator('[data-post-id]')).to_have_count(20)
    expect(community.get_by_text('示範純文字動態')).to_have_count(0)
    community.get_by_role('button', name='睇更多動態').click()
    expect(community.get_by_text('示範純文字動態')).to_be_visible()
    assert page.evaluate('feedCalls.at(-1).p_mine && feedCalls.at(-1).p_before_id') == 'demo-private-0'
    community.get_by_role('button', name='全部', exact=True).click()
    expect(community.locator('[data-post-id]')).to_have_count(2)
    expect(community.get_by_text('示範純文字動態')).to_be_visible()
    assert page.evaluate('signedBatches[0]') == {'paths': writes[0]['p_photo_paths'], 'seconds': 600}

    page.evaluate('''async () => {
      const admin = document.createElement('main');
      admin.id = 'admin-fixture';
      document.body.append(admin);
      const photos = Array.from({length: 6}, (_, i) => `demo/post-${i}.jpg`);
      const posts = [{id: 'demo-post', caption: '示範動態審核', tags: ['示範動態標籤'],
        photo_paths: [...photos, '../invalid'], created_at: new Date().toISOString()}];
      for (let row = 0; row < 16; row++) {
        posts.push({id: 'demo-' + row, created_at: new Date().toISOString(),
          photo_paths: Array.from({length: 6}, (_, i) => `demo/${row}-${i}.jpg`)});
      }
      const reports = [{id: 'demo-report', target_id: 'demo-post', kind: 'post', reason: 'photo',
        content: '示範檢舉', tags: ['示範檢舉標籤'], photo_paths: photos, created_at: posts[0].created_at}];
      signedBatches.length = 0;
      const db = {rpc: async () => ({data: {posts, reports, stories: []}}), storage: sb.storage};
      await window.community.admin({db, main: admin, header: '', active: () => true});
    }''')
    admin = page.locator('#admin-fixture')
    for heading, tag in [('待處理檢舉', '#示範檢舉標籤'), ('動態管理', '#示範動態標籤')]:
        section = admin.get_by_role('heading', name=heading, exact=True).locator('..')
        row = section.locator('.card').first
        expect(row.locator('img.com-admin-photo')).to_have_count(6)
        expect(row.get_by_text(tag, exact=True)).to_have_count(1)
    batches = page.evaluate('signedBatches')
    assert [(len(batch['paths']), batch['seconds']) for batch in batches] == [(100, 600), (2, 600)]
    assert not check['errors'], check['errors']
    assert not console_errors, console_errors
    page.close()


if __name__ == '__main__':
    with ThreadingHTTPServer(('127.0.0.1', 0), partial(V1['P2']['QuietHandler'], directory=V1['ROOT'])) as server, sync_playwright() as p:
        Thread(target=server.serve_forever, daemon=True).start()
        browser = p.chromium.launch()
        flow(browser, f'http://127.0.0.1:{server.server_port}')
        browser.close()
    print('PASS community user post (390×844): composer, uploads, preview, visibility and tutorial guard')
