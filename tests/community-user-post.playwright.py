"""Offline acceptance for the community composer on a 390×844 viewport."""
from functools import partial
from http.server import ThreadingHTTPServer
from io import BytesIO
from pathlib import Path
import re
import runpy
from threading import Thread

from PIL import Image
from playwright.sync_api import expect, sync_playwright

V1 = runpy.run_path(str(Path(__file__).with_name('community-v1.playwright.py')))
CATCH_ID = V1['CATCH_ID']
FIXTURE = r"""catchId => {
  const original = sb.rpc;
  state.catches = [{
    id: catchId, userId: state.user.id, isMine: true, species: '黃腳鱲', weight: 0.7257, length: 23,
    spot: '示範私人街名', spotArea: '西貢', latitude: 22.25, longitude: 114.15, notes: '示範私人備註'
  }];
  const posts = [];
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
        if (!path.startsWith(state.user.id + '/') || options.upsert || file.type !== 'image/jpeg')
          throw Error('Unexpected upload');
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
      if (window.rejectPostLength) return {error: {message: 'COMMUNITY_TOO_LONG'}};
      postWrites.push(args);
      posts.unshift({
        id: args.p_id, name: '示範釣友', created_at: new Date().toISOString(), mine: true,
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
    Image.new('RGB', (width, 20), 'teal').save(output, 'PNG')
    return {'name': f'示範-{width}.png', 'mimeType': 'image/png', 'buffer': output.getvalue()}


def flow(browser, origin):
    console_errors = []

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
    page.locator('#bottom-nav').get_by_role('button', name='社群').click()
    community = V1['P2']['active_view'](page, 'community')
    entry = community.get_by_role('button', name='分享你的釣魚生活...')
    panel = page.get_by_role('dialog')
    entry.click()
    expect(panel.get_by_role('heading', name='發佈動態')).to_be_visible()
    expect(panel.get_by_role('button', name='魚獲分享', exact=True)).to_have_attribute('aria-pressed', 'true')
    panel.get_by_role('button', name='釣具分享', exact=True).click()
    expect(panel.get_by_role('group', name='分類').locator('[aria-pressed=true]')).to_have_text('釣具分享')
    expect(panel.get_by_text('0 / 500')).to_be_visible()
    field = panel.get_by_role('textbox', name='動態內容')
    field.fill('魚' * 501)
    expect(field).to_have_value('魚' * 500)
    field.evaluate('''field => {
      field.value = '魚'.repeat(500) + '🐟';
      field.dispatchEvent(new InputEvent('input', {bubbles: true, isComposing: true}));
    }''')
    expect(panel.get_by_text('501 / 500')).to_be_visible()
    panel.get_by_role('button', name='預覽', exact=True).click()
    expect(panel.get_by_role('alert')).to_have_text('最多可以寫 500 字。')
    expect(panel.get_by_role('heading', name='發佈動態')).to_be_visible()
    field.fill('示範動態\n記錄今日收穫')
    with page.expect_file_chooser() as chooser:
        panel.get_by_label('新增照片（最多 6 張）').click()
    chooser.value.set_files([demo_photo(i) for i in range(21, 28)])
    expect(panel.locator('figure')).to_have_count(6)
    expect(panel.get_by_text('最多可新增 6 張相片。')).to_be_visible()
    original = panel.locator('figure img').evaluate_all('(items) => items.map(item => item.src)')
    panel.get_by_role('button', name='前移相片 2').click()
    expect(panel.locator('figure').first.locator('img')).to_have_attribute('src', original[1])
    expect(panel.locator('figure').first.get_by_text('封面')).to_be_visible()
    panel.get_by_role('button', name='移除相片 2').click()
    for position in (5, 4, 3):
        panel.get_by_role('button', name=f'移除相片 {position}').click()
    panel.get_by_role('button', name='關聯魚獲').click()
    expect(panel.get_by_role('heading', name='選擇魚獲紀錄')).to_be_visible()
    panel.get_by_role('button', name='黃腳鱲').click()
    panel.get_by_role('button', name='釣點 選填').click()
    expect(panel.get_by_role('heading', name='選擇釣點')).to_be_visible()
    panel.get_by_role('button', name='西貢', exact=True).click()
    expect(panel.get_by_role('switch', name='公開釣點')).not_to_be_checked()
    panel.get_by_role('button', name='主題標籤').click()
    expect(panel.locator('.com-composer-choices').first.get_by_role('button')).to_have_text(
        ['#船釣', '#岸釣', '#青斑', '#黃腳鱲', '#釣魚日常', '#釣具分享', '#技巧心得'])
    panel.get_by_role('button', name='#船釣', exact=True).click()
    panel.get_by_role('textbox', name='自訂標籤').fill('示範心得')
    panel.get_by_role('button', name='新增標籤').click()
    expect(panel.locator('[aria-pressed=true]')).to_have_text(['#船釣', '#示範心得'])
    panel.get_by_role('button', name='完成').click()
    panel.get_by_role('button', name='公開設定').click()
    expect(panel.get_by_role('button', name='僅好友可見')).to_have_count(0)
    panel.get_by_role('button', name='僅自己可見', exact=True).click()
    panel.get_by_role('button', name='預覽', exact=True).click()
    expect(panel.get_by_text('僅自己可見 · 釣點已隱藏')).to_be_visible()
    expect(panel.get_by_text('黃腳鱲', exact=False)).to_contain_text('23 cm')
    expect(panel.get_by_text('示範私人街名')).to_have_count(0)
    expect(panel.locator('figure').first.get_by_text('封面')).to_be_visible()

    # Confirm is independently guarded even if tutorial mode starts after opening the preview.
    page.evaluate('state.tutorial = {...state.tutorial, on: true}')
    panel.get_by_role('button', name='確認發佈').click()
    expect(panel.get_by_role('alert')).to_have_text('而家未能發佈動態。')
    assert page.evaluate('[photoWrites, postWrites]') == [[], []]
    page.evaluate('state.tutorial.on = false; window.startTutorialOnUpload = true')
    panel.get_by_role('button', name='確認發佈').click()
    expect(panel.get_by_role('alert')).to_have_text('而家未能發佈動態。')
    assert page.evaluate('[photoWrites.length, postWrites.length]') == [1, 0]
    page.evaluate('state.tutorial.on = false; window.startTutorialOnUpload = false; window.rejectPostLength = true')
    panel.get_by_role('button', name='確認發佈').click()
    expect(panel.get_by_role('alert')).to_have_text('最多可以寫 500 字。')
    page.evaluate('window.rejectPostLength = false')
    panel.get_by_role('button', name='確認發佈').click()
    expect(panel).to_have_count(0)
    post = community.locator('[data-post-id]').first
    expect(post).to_be_visible()
    expect(post.locator('.com-name time')).to_be_visible()
    expect(post.get_by_text('西貢')).to_have_count(0)
    expect(post.get_by_text('黃腳鱲', exact=False)).to_contain_text('23 cm')
    expect(post.get_by_text('#示範心得')).to_be_visible()
    writes, photos = page.evaluate('[postWrites, photoWrites]')
    assert len(writes) == 1
    assert [item['width'] for item in photos] == [22, 23]
    assert writes[0] == {
        'p_id': writes[0]['p_id'], 'p_category': '釣具分享', 'p_body': '示範動態\n記錄今日收穫',
        'p_photo_paths': [item['path'] for item in photos], 'p_catch': CATCH_ID, 'p_area': None,
        'p_tags': ['船釣', '示範心得'], 'p_only_me': True
    }
    assert all('/' + writes[0]['p_id'] + '_' in item['path'] for item in photos)
    community.get_by_role('button', name='全部', exact=True).click()
    expect(post).to_have_count(0)
    expect(community.get_by_text('暫時未有動態')).to_be_visible()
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
    panel.get_by_role('button', name='釣點 選填').click()
    panel.get_by_role('button', name='西貢', exact=True).click()
    panel.get_by_role('switch', name='公開釣點').check()
    panel.get_by_role('button', name='預覽', exact=True).click()
    expect(panel.get_by_text('公開 · 釣點：西貢')).to_be_visible()
    panel.get_by_role('button', name='確認發佈').click()
    expect(post.locator('.com-name')).to_contain_text('西貢')
    expect(post.get_by_text('示範純文字動態')).to_be_visible()
    assert page.evaluate('postWrites[1].p_photo_paths') == []
    page.evaluate('seedPrivatePosts()')
    community.get_by_role('button', name='我的', exact=True).click()
    expect(community.locator('[data-post-id]')).to_have_count(20)
    expect(community.get_by_text('示範純文字動態')).to_have_count(0)
    community.get_by_role('button', name='睇更多動態').click()
    expect(community.get_by_text('示範純文字動態')).to_be_visible()
    assert page.evaluate('feedCalls.at(-1).p_mine && feedCalls.at(-1).p_before_id') == 'demo-private-0'
    community.get_by_role('button', name='全部', exact=True).click()
    expect(community.locator('[data-post-id]')).to_have_count(1)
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
