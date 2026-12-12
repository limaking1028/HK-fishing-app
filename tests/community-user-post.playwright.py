"""Offline acceptance for the community composer on a 390×844 viewport."""
from functools import partial
from http.server import ThreadingHTTPServer
from io import BytesIO
from pathlib import Path
import os
from random import Random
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
  state.user.id = '12345678-1234-1234-1234-123456789abc';
  state.user.avatar = '釣';
  window.avatarWrites = [];
  window.avatarUploads = [];
  sb.from = table => {
    const query = originalFrom(table);
    if (table === 'users') query.update = values => ({
      eq: (key, id) => {
        if (key !== 'id' || id !== state.user.id) throw Error('Unexpected avatar account');
        return {select: () => ({single: async () => {
          avatarWrites.push(values);
          return window.failAvatarUpdate ? {error: Error("Mock update failure")} : {data: values};
        }})};
      }
    });
    return query;
  };
  state.catches = [{
    id: catchId, userId: state.user.id, isMine: true, species: '黃腳鱲', weight: 0.7257, length: 0,
    spot: '示範私人街名', spotArea: '西貢', latitude: 22.25, longitude: 114.15, notes: '示範私人備註'
  }];
  state.catches.push(
    {...state.catches[0], id: crypto.randomUUID(), species: '示範測試魚獲', isTest: true},
    {...state.catches[0], id: crypto.randomUUID(), species: '示範排除魚獲', adminExcluded: true}
  );
  const posts = [{
    id: 'demo-legacy', name: '示範舊釣友', avatar: '🎣', created_at: new Date().toISOString(),
    category: '釣具分享', tags: ['技巧心得'], caption: '示範舊文'.repeat(15), public_area: '西貢'
  }, {
    id: 'demo-legacy-catch', name: '示範舊釣友', created_at: new Date().toISOString(),
    category: null, species: '黃腳鱲', weight_kg: 0.7257, length_cm: 35, public_area: '西貢',
    photo_url: 'https://photo-fixture.invalid/32', caption: '示範舊魚獲'
  }];
  window.setLegacyAvatar = avatar => {
    state.user.avatar = avatar;
    posts.find(post => post.id === 'demo-legacy').avatar = avatar;
  };
  window.postWrites = [];
  window.photoWrites = [];
  window.feedCalls = [];
  window.seedPrivatePosts = () => {
    for (let i = 0; i < 20; i++) posts.unshift({
      id: 'demo-private-' + i, name: '示範釣友', created_at: new Date().toISOString(), mine: true,
      category: '釣魚日常', caption: '示範私人帖', only_me: true
    });
  };
  window.seedPhotoPosts = () => {
    posts.unshift({...posts.find(post => post.id === 'demo-legacy-catch'),
      id: 'demo-legacy-portrait', photo_url: 'https://photo-fixture.invalid/31'});
    for (const [layout, widths] of [
      ['1-landscape', [32]], ['1-portrait', [31]], ['2', [31, 32]],
      ['3', [31, 32, 33]], ['4', [31, 32, 33, 34]]
    ]) {
      posts.unshift({id: 'demo-photos-' + layout, name: '示範釣友', created_at: new Date().toISOString(),
        category: '釣魚日常', caption: '示範相片排版', photo_paths: widths.map(width => `demo/round6-${width}.png`),
        ...(layout === '3' ? {category: '魚獲分享', species: '黃腳鱲', weight_kg: 0.7257, length_cm: 35} : {})});
    }
  };
  window.signedBatches = [];
  sb.storage = {from: bucket => {
    if (bucket === 'community-avatars') return {
      getPublicUrl: path => ({data: {publicUrl: 'https://avatar-fixture.invalid/' + path}}),
      upload: async (path, file, options) => {
        const bytes = new Uint8Array(await file.arrayBuffer());
        let exif = false;
        for (let offset = 2; offset + 4 < bytes.length && bytes[offset] === 0xff;) {
          const marker = bytes[offset + 1];
          if (marker === 0xda) break;
          if (marker === 0xe1 && String.fromCharCode(...bytes.slice(offset + 4, offset + 10)) === 'Exif\0\0') exif = true;
          offset += 2 + (bytes[offset + 2] * 256 + bytes[offset + 3]);
        }
        const bitmap = await createImageBitmap(file);
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 256;
        const context = canvas.getContext('2d');
        context.drawImage(bitmap, 0, 0);
        const top = Array.from(context.getImageData(128, 20, 1, 1).data);
        const bottom = Array.from(context.getImageData(128, 235, 1, 1).data);
        avatarUploads.push({path, options, width: bitmap.width, height: bitmap.height, type: file.type,
          size: file.size, exif, top, bottom});
        bitmap.close();
        return window.failAvatarUpload ? {error: Error("Mock upload failure")} : {data: {path}};
      }
    };
    if (bucket !== 'community-post-photos') throw Error('Unexpected bucket');
    return {
      upload: async (path, file, options) => {
        const expectedPath = new RegExp('^' + state.user.id + '/[0-9a-f-]{36}_[0-9a-f-]{36}[.]jpg$');
        if (!expectedPath.test(path) || options.upsert || options.contentType !== 'image/jpeg' ||
            file.type !== 'image/jpeg' || file.size > 5 * 1024 * 1024)
          return {error: {statusCode: '400', message: 'Rejected by mock bucket rules'}};
        if (window.missingBucket) return {error: {statusCode: '404', message: 'Bucket not found'}};
        const bitmap = await createImageBitmap(file);
        photoWrites.push({path, width: bitmap.width, height: bitmap.height, size: file.size});
        bitmap.close();
        if (window.startTutorialOnUpload) state.tutorial.on = true;
        return {data: {path}};
      },
      createSignedUrls: async (paths, seconds) => {
        signedBatches.push({paths, seconds});
        return {data: paths.map(path => {
          const fixture = path.match(/^demo\/round6-(3[1-4])[.]png$/);
          if (fixture) return {path, signedUrl: 'https://photo-fixture.invalid/' + fixture[1]};
          const photo = photoWrites.find(photo => photo.path === path);
          return {path, signedUrl: photo && [22, 23].includes(photo.width)
            ? 'https://photo-fixture.invalid/' + photo.width : '/photos/黃腳鱲.webp'};
        })};
      }
    };
  }};
  sb.rpc = async (name, args = {}) => {
    if (name === 'ai_training_consent_get') return {data:[{consent:false, version:'2026-12-12'}]};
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
      const categories = ['魚獲分享', '釣魚日常', '釣魚交流'];
      const tags = args.p_tags;
      if (!tags.length || tags.length > 4 || new Set(tags).size !== tags.length ||
          tags.some(tag => !categories.includes(tag) && tag !== '其他') ||
          args.p_photo_paths.some(path => !photoWrites.some(photo => photo.path === path)))
        return {error: {message: 'COMMUNITY_UNAVAILABLE'}};
      const category = tags.find(tag => categories.includes(tag)) || '釣魚日常';
      postWrites.push(args);
      posts.unshift({
        id: args.p_id, avatar: state.user.avatar, name: '示範釣友', created_at: new Date().toISOString(), mine: true,
        category, caption: args.p_body, photo_paths: args.p_photo_paths,
        ...(args.p_catch ? {species:'黃腳鱲', weight_kg:0.7257, length_cm:null} : {}),
        public_area: args.p_area, tags: args.p_tags, only_me: args.p_only_me,
        discussion: {liked: false, likes: 0, comment_count: 1,
          comments: [{id: 'demo-comment', name: '示範釣友', body: '好收穫！'}]}
      });
      return {data: true};
    }
    if (name === 'community_visible_posts') return {data: args.p_ids};
    return original(name, args);
  };
}"""


def demo_photo(width, scale=1):
    output = BytesIO()
    colors = ('teal', 'salmon', 'gold', 'steelblue')
    height = {22: 60, 31: 52, 32: 18, 33: 25, 34: 40}.get(width, 12)
    Image.new('RGB', (width * scale, height * scale), colors[width % len(colors)]).save(output, 'PNG')
    return {'name': f'示範-{width}.png', 'mimeType': 'image/png', 'buffer': output.getvalue()}


def large_demo_photos():
    random = Random(3)
    for index, dimensions in enumerate(((2600, 4200), (4200, 2600), (4200, 2600), (4200, 2600))):
        png = index == 3
        mode = 'L' if png else 'RGB'
        pixels = random.randbytes(dimensions[0] * dimensions[1] * len(mode))
        output = BytesIO()
        image = Image.frombytes(mode, dimensions, pixels)
        if png:
            image.save(output, 'PNG')
        else:
            image.save(output, 'JPEG', quality=90)
        data = output.getvalue()
        assert 8 * 1024**2 <= len(data) <= 12 * 1024**2
        yield {'name': f'示範大相-{index + 1}.' + ('png' if png else 'jpg'),
               'mimeType': 'image/png' if png else 'image/jpeg', 'buffer': data}


def check_photo_layout(images):
    assert images.evaluate_all("""([cover, thumb]) => {
      if (!cover.naturalHeight || !thumb.naturalWidth) return false;
      const coverBox = cover.getBoundingClientRect();
      const thumbBox = thumb.getBoundingClientRect();
      return cover.naturalHeight > cover.naturalWidth &&
        thumb.naturalWidth > thumb.naturalHeight &&
        getComputedStyle(cover).objectFit === 'contain' &&
        Math.abs(coverBox.height - innerHeight * 0.6) < 1 &&
        Math.abs(thumbBox.width - thumbBox.height) < 1;
    }""")


def check_feed_photos(photos, layout):
    images = photos.locator('img')
    count = int(layout[0])
    expect(images).to_have_count(count)
    images.evaluate_all('(images) => Promise.all(images.map(image => image.decode()))')
    visible = photos.locator('button:visible')
    expect(visible).to_have_count(min(count, 3))
    boxes = [tile.bounding_box() for tile in visible.all()]
    first = boxes[0]

    def near(a, b):
        assert abs(a - b) < 1.5, (a, b)

    if count == 1:
        photo_area = photos.bounding_box()
        card = photos.locator('..')
        card_box = card.bounding_box()
        header = card.locator('.com-byline').bounding_box()
        copy = card.locator('.com-post-copy').bounding_box()
        near(first['width'], photo_area['width'] * .9)
        left_gap = first['x'] - card_box['x']
        right_gap = card_box['x'] + card_box['width'] - first['x'] - first['width']
        assert first['width'] < card_box['width']
        assert left_gap > 1 and right_gap > 1
        near(left_gap, right_gap)
        assert first['y'] - header['y'] - header['height'] > 1
        assert copy['y'] - first['y'] - first['height'] > 1

    if layout == '1-landscape':
        assert first['height'] < first['width']
        ratio = images.first.evaluate('image => image.naturalWidth / image.naturalHeight')
        near(first['width'] / ratio, first['height'])
        return
    for box in boxes:
        near(box['width'] * (.75 if layout == '1-portrait' else 1), box['height'])
    if layout == '1-portrait':
        expect(images.first).to_have_css('object-fit', 'cover')
    if count >= 2:
        right = boxes[1]
        near(right['y'], first['y'])
        gap = right['x'] - first['x'] - first['width']
        assert 1.9 <= gap <= 4.1
        if count == 2:
            near(first['width'], right['width'])
        else:
            bottom = boxes[2]
            near(bottom['x'], right['x'])
            near(bottom['y'], right['y'] + right['height'] + gap)
            near(bottom['width'], right['width'])
            near(first['width'], right['width'] + bottom['width'] + gap)
    near(photos.bounding_box()['height'], first['height'])
    if count == 4:
        expect(visible.nth(2).locator('.com-photos-more')).to_have_text('+1')
        expect(images.nth(3)).to_be_hidden()


def gallery_touch(viewer, phase, dx=0, dy=0):
    viewer.evaluate("""(viewer, [phase, dx, dy]) => {
      const image = viewer.querySelector('.pz-track > [aria-hidden="false"] img');
      const touch = new Touch({identifier: 1, target: image, clientX: 180 + dx, clientY: 350 + dy});
      image.dispatchEvent(new TouchEvent('touch' + phase, {
        bubbles: true, cancelable: true, touches: phase === 'end' ? [] : [touch], changedTouches: [touch]
      }));
    }""", [phase, dx, dy])


def track_offset(track):
    return track.evaluate('element => new DOMMatrixReadOnly(getComputedStyle(element).transform).m41')


def select_demo_tag(panel):
    panel.get_by_role('button', name='主題標籤').click()
    panel.get_by_role('button', name='#其他', exact=True).click()
    panel.get_by_role('button', name='完成').click()


def context_menu_blocked(image):
    return image.evaluate("""element => !element.dispatchEvent(
      new MouseEvent('contextmenu', {bubbles: true, cancelable: true})
    )""")


def check_catch_colors(container):
    tag_color = container.locator('.com-post-tags li').first.evaluate('tag => getComputedStyle(tag).color')
    colors = container.locator('.com-related-catch > div').evaluate_all("""rows => rows.map(row => [
      getComputedStyle(row.querySelector('strong')).color, getComputedStyle(row).color
    ])""")
    assert colors == [[tag_color, 'rgb(255, 255, 255)']] * 3
    assert tag_color != 'rgb(255, 255, 255)'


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



FISH_AVATAR = 'assets/avatars/fish.webp?v=community-round8'


def custom_avatar_flow(page, settings, account_avatar):
    dialog = page.get_by_role('dialog', name='裁切頭像')
    custom = settings.get_by_role('button', name='自訂')
    image = Image.new('RGB', (160, 80), 'red')
    image.paste('blue', (80, 0, 160, 80))
    exif = Image.Exif()
    exif[274] = 6  # EXIF rotates left/right colours into top/bottom.
    fixture = BytesIO()
    image.save(fixture, format='JPEG', exif=exif)

    def choose():
        with page.expect_file_chooser() as chooser:
            custom.click()
        chooser.value.set_files({'name': 'portrait.jpg', 'mimeType': 'image/jpeg', 'buffer': fixture.getvalue()})
        expect(dialog).to_be_visible()
        dialog.get_by_role('slider', name='縮放').focus()
        dialog.get_by_role('slider').press('ArrowRight')
        expect(dialog.get_by_role('slider')).to_have_value('1.01')

    choose()
    dialog.get_by_role('button', name='取消').click()
    expect(dialog).to_be_hidden()
    assert page.evaluate('avatarUploads.length') == 0

    choose()
    page.keyboard.press('Escape')
    expect(dialog).to_be_hidden()
    expect(custom).to_be_enabled()
    assert page.evaluate('avatarUploads.length') == 0

    for flag, uploads, writes in [('failAvatarUpload', 1, 1), ('failAvatarUpdate', 2, 2)]:
        page.evaluate('flag => window[flag] = true', flag)
        choose()
        dialog.get_by_role('button', name='確定').click()
        expect(page.get_by_text('頭像儲存失敗，請稍後再試', exact=True)).to_be_visible()
        expect(custom).to_be_enabled()
        expect(custom).to_have_attribute('aria-pressed', 'false')
        expect(account_avatar.locator('img')).to_have_attribute('src', 'assets/avatars/boat.webp?v=community-round8')
        assert page.evaluate('state.user.avatar') == 'builtin:boat'
        assert page.evaluate('avatarUploads.length') == uploads
        assert page.evaluate('avatarWrites.length') == writes
        page.evaluate('flag => window[flag] = false', flag)

    page.evaluate("""() => {
      window.originalAvatarBitmapDecoder = window.createImageBitmap;
      window.avatarBitmapOptionFailures = 0;
      window.createImageBitmap = function (file, options) {
        if (options?.imageOrientation === 'from-image') {
          window.avatarBitmapOptionFailures++;
          throw new TypeError('Unsupported imageOrientation option');
        }
        return window.originalAvatarBitmapDecoder.apply(this, arguments);
      };
    }""")
    try:
        choose()
        assert page.evaluate('avatarBitmapOptionFailures') == 1
    finally:
        page.evaluate('() => { window.createImageBitmap = window.originalAvatarBitmapDecoder; }')
    if os.environ.get('COMMUNITY_ROUND8_SCREENSHOTS'):
        page.screenshot(path=Path(os.environ['COMMUNITY_ROUND8_SCREENSHOTS']) / '04-avatar-crop.png')
    canvas = dialog.locator('canvas')
    before = canvas.evaluate('canvas => canvas.toDataURL()')
    box = canvas.bounding_box()
    page.mouse.move(box['x'] + 120, box['y'] + 120)
    page.mouse.down()
    page.mouse.move(box['x'] + 120, box['y'] + 135)
    page.mouse.up()
    assert before != canvas.evaluate('canvas => canvas.toDataURL()')
    dialog.get_by_role('button', name='確定').click()
    expect(custom).to_have_attribute('aria-pressed', 'true')
    avatar_url = re.compile(r'^https://avatar-fixture[.]invalid/[0-9a-f-]{36}/avatar[.]jpg[?]v=[0-9]{10,14}$')
    expect(custom.locator('img')).to_have_attribute('src', avatar_url)
    page.wait_for_function("""() => document.querySelector('#settings-avatar-options [value=custom] img')?.naturalWidth > 0""")
    expect(account_avatar.locator('img')).to_have_attribute('src', avatar_url)
    uid = page.evaluate('state.user.id')
    uploads = page.evaluate('avatarUploads')
    assert len(uploads) == 3
    uploaded = uploads[-1]
    assert uploaded['path'] == f'{uid}/avatar.jpg'
    assert uploaded['options'] == {'upsert': True, 'contentType': 'image/jpeg', 'cacheControl': '31536000'}
    assert (uploaded['type'], uploaded['width'], uploaded['height'], uploaded['exif']) == ('image/jpeg', 256, 256, False)
    assert uploaded['size'] <= 61440
    assert uploaded['top'][0] > 230 and uploaded['bottom'][2] > 230, uploaded
    assert re.fullmatch(rf'custom:{uid}/avatar[.]jpg[?]v=[0-9]{{10,14}}', page.evaluate('avatarWrites.at(-1).avatar'))
    return avatar_url

def flow(browser, origin):
    console_errors = []
    screenshot_dir = (os.environ.get('COMMUNITY_ROUND3_SCREENSHOTS')
                      or os.environ.get('COMMUNITY_ROUND2_SCREENSHOTS'))

    def shot(name, directory=screenshot_dir):
        if directory:
            destination = Path(directory)
            destination.mkdir(parents=True, exist_ok=True)
            page.screenshot(path=destination / f'{name}.png')

    def round4_shot(name):
        shot(name, os.environ.get('COMMUNITY_ROUND4_SCREENSHOTS'))

    def configure(page):
        # Leaflet is outside this flow. Stub its assets together with the CDN client.
        # Remove the two Leaflet integrity hashes from the local test response.
        html = (V1['ROOT'] / 'index.html').read_text()
        html = re.sub(r"('https://unpkg[.]com/leaflet[^']+[.]js'), 'sha256-[^']+'", r"\1", html)
        html = re.sub(r"^\s*leafletStyle[.]integrity = '[^']+';\n", '', html, flags=re.MULTILINE)
        page.route(origin + '/index.html', lambda route: route.fulfill(content_type='text/html; charset=utf-8', body=html))
        page.route('https://**/*', lambda route: route.fulfill(
            status=200, headers={'Access-Control-Allow-Origin': '*'}, body=''))
        page.route('https://photo-fixture.invalid/*', lambda route: route.fulfill(
            content_type='image/png', body=demo_photo(int(route.request.url.rsplit('/', 1)[1]), scale=30)['buffer']))
        page.route('https://avatar-fixture.invalid/**', lambda route: route.fulfill(
            status=404) if '/aaaaaaaa-' in route.request.url else route.fulfill(
            content_type='image/png', body=demo_photo(21)['buffer']))
        page.on('console', lambda message: console_errors.append(message.text)
                if message.type == 'error' and '/aaaaaaaa-' not in message.location.get('url', '') else None)

    page, check = V1['P2']['make_page'](browser, origin, V1['SIZE'], configure=configure)
    page.evaluate(FIXTURE, CATCH_ID)
    nav = page.locator('#bottom-nav')
    nav.get_by_role('button', name='我的').click()
    my = V1['P2']['active_view'](page, 'my')
    account_avatar = my.locator('.my-account-avatar:has(+ .my-account-name)')
    expect(account_avatar.locator('img')).to_have_attribute('src', FISH_AVATAR)
    my.get_by_role('button', name='設定').click()
    settings = page.locator('#name-modal')
    choices = settings.locator('#settings-avatar-options button')
    expect(choices).to_have_count(6)
    expect(choices.locator('img')).to_have_count(5)
    assert choices.evaluate_all("buttons => buttons.map(button => button.value)") == [
        'builtin:fish', 'builtin:boat', 'builtin:rod', 'builtin:hook', 'builtin:float', 'custom']
    page.wait_for_function("Array.from(document.querySelectorAll('#settings-avatar-options img')).every(img => img.naturalWidth === 512)")
    expect(settings.locator('#settings-avatar-options button[aria-pressed="true"]')).to_have_count(0)
    assert choices.evaluate_all("""buttons => buttons.every(button => {
      const image = button.querySelector('.com-avatar');
      const box = image.getBoundingClientRect();
      return button.getBoundingClientRect().right <= innerWidth && box.width === box.height && box.width === 48
        && (!image.firstElementChild || getComputedStyle(image.firstElementChild).objectFit === 'cover');
    })""")
    for old in ['builtin:wave', 'builtin:lighthouse', 'builtin:crab', 'builtin:unknown', '🎣', '', None]:
        settings.get_by_role('button', name='返回').click()
        page.evaluate('setLegacyAvatar', old)
        nav.get_by_role('button', name='釣港圈').click()
        expect(page.locator('[data-post-id="demo-legacy"] .com-avatar img')).to_have_attribute('src', FISH_AVATAR)
        nav.get_by_role('button', name='我的').click()
        expect(account_avatar.locator('img')).to_have_attribute('src', FISH_AVATAR)
        my.get_by_role('button', name='設定').click()
        expect(settings.locator('#settings-avatar-options button[aria-pressed="true"]')).to_have_count(0)

    avatar = settings.get_by_role('button', name='船', exact=True)
    page.evaluate('state.tutorial = {...state.tutorial, on: true}')
    avatar.click()
    assert page.evaluate('avatarWrites') == []
    page.evaluate('state.tutorial.on = false')
    avatar.click()
    expect(avatar).to_have_attribute('aria-pressed', 'true')
    assert page.evaluate('avatarWrites') == [{'avatar': 'builtin:boat'}]
    avatar_url = custom_avatar_flow(page, settings, account_avatar)
    shot('06-avatar-settings')
    settings.get_by_role('button', name='返回').click()
    expect(account_avatar.locator('img')).to_have_attribute('src', avatar_url)
    shot('05-my-avatar')
    page.evaluate('feedCalls.length = 0')  # avatar settings visits reload the feed; count only the community visit below
    page.locator('#bottom-nav').get_by_role('button', name='釣港圈').click()
    community = V1['P2']['active_view'](page, 'community')
    entry = community.get_by_role('button', name='分享你的釣魚生活...')
    panel = page.get_by_role('dialog')
    expect(entry.locator('.com-avatar img')).to_have_attribute('src', avatar_url)
    assert page.evaluate("""() => {
      const originalClient = sb;
      const avatar = state.user.avatar;
      const template = document.createElement('template');
      const noPublicUrl = {storage: {from: () => ({getPublicUrl: () => ({data: null})})}};
      try {
        return [null, noPublicUrl].map(client => {
          sb = client;
          template.innerHTML = community.avatarHtml(avatar);
          return template.content.querySelector('img').getAttribute('src');
        });
      } finally {
        sb = originalClient;
      }
    }""") == [FISH_AVATAR, FISH_AVATAR]
    assert page.evaluate("""() => {
      const html = document.createElement('div');
      html.innerHTML = community.avatarHtml('custom:https://x.test/a.jpg');
      return html.querySelector('img').getAttribute('src');
    }""") == FISH_AVATAR
    with page.expect_request('https://avatar-fixture.invalid/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee/avatar.jpg?v=1234567890'):
        page.evaluate("""() => {
          const box = document.createElement('div');
          box.id = 'avatar-not-found';
          box.innerHTML = community.avatarHtml('custom:aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee/avatar.jpg?v=1234567890');
          box.querySelector('img').loading = 'eager';
          document.body.prepend(box);
        }""")
    missing = page.locator('#avatar-not-found img')
    expect(missing).to_have_attribute('src', FISH_AVATAR)
    page.locator('#avatar-not-found').evaluate('box => box.remove()')
    legacy = community.locator('[data-post-id="demo-legacy"]')
    expect(legacy.locator('.com-post-copy p')).to_have_text('示範舊文' * 15)
    expect(legacy.locator('.com-meta')).to_contain_text('西貢')
    expect(legacy.locator('.com-avatar img')).to_have_attribute('src', FISH_AVATAR)
    legacy.scroll_into_view_if_needed()
    shot('07-legacy-avatar-fish')
    expect(legacy.get_by_text('#技巧心得')).to_be_visible()
    filters = community.get_by_role('group', name='動態篩選')
    font = filters.locator('.hkf-text-size')
    expect(font).to_have_text('字體 A · 標準')
    round4_shot('01-feed-filters')
    entry.click()
    expect(panel.get_by_role('heading', name='發佈動態')).to_be_visible()
    expect(panel.get_by_role('group', name='分類')).to_have_count(0)
    expect(panel.get_by_role('button', name='主題標籤')).to_contain_text('必選')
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
    panel.get_by_role('button', name='預覽', exact=True).click()
    expect(panel.get_by_role('alert')).to_have_text('請至少揀一個標籤。')
    expect(panel.get_by_role('heading', name='發佈動態')).to_be_visible()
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
    expect(panel.locator('img[data-zoom], [data-com-action="zoom-photo"]')).to_have_count(0)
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
    tags = ['魚獲分享', '釣魚日常', '釣魚交流', '其他']
    expect(panel.locator('.com-composer-choices').get_by_role('button')).to_have_text(
        ['#' + tag for tag in tags])
    expect(panel.get_by_role('textbox')).to_have_count(0)
    selected_tags = ['其他', '釣魚交流', '魚獲分享', '釣魚日常']
    for tag in selected_tags:
        panel.get_by_role('button', name='#' + tag, exact=True).click()
    expect(panel.locator('[aria-pressed=true]')).to_have_text(['#' + tag for tag in tags])
    expect(panel.get_by_text('4 / 4 個標籤')).to_be_visible()
    shot('02-tags')
    panel.get_by_role('button', name='完成').click()
    panel.get_by_role('button', name='公開設定').click()
    expect(panel.get_by_role('button', name='僅好友可見')).to_have_count(0)
    panel.get_by_role('button', name='僅自己可見', exact=True).click()
    panel.get_by_role('button', name='預覽', exact=True).click()
    expect(panel.get_by_text('僅自己可見', exact=True)).to_have_count(0)
    expect(panel.get_by_text('魚獲分享', exact=True)).to_have_count(0)
    expect(panel.get_by_text('釣點')).to_have_count(0)
    assert context_menu_blocked(panel.locator('figure img').first)
    panel.locator('figure img').evaluate_all('(images) => Promise.all(images.map(image => image.decode()))')
    check_photo_layout(panel.locator('figure img'))
    shot('03-preview')
    panel.locator('.com-composer-body').evaluate('body => { body.scrollTop = body.scrollHeight; }')
    shot('03-preview-bottom')
    expect(panel.locator('img[data-zoom], [data-com-action="zoom-photo"]')).to_have_count(0)
    facts = ['魚種：黃腳鱲', '重量：1.2 斤', '長度：未填']
    expect(panel.locator('.com-related-catch > div')).to_have_text(facts)
    check_catch_colors(panel)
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
    expect(post.locator('.com-byline .com-avatar img')).to_be_visible()
    expect(post.locator('.com-post-photos img')).to_have_count(2)
    assert context_menu_blocked(post.locator('.com-post-photos img').first)
    post.locator('.com-post-photos img').evaluate_all('(images) => Promise.all(images.map(image => image.decode()))')
    check_feed_photos(post.locator('.com-post-photos'), '2')
    shot('04-published')
    copy = post.locator('.com-post-copy')
    copy.scroll_into_view_if_needed()
    round4_shot('02-feed-standard')
    scaled = post.locator('.com-post-copy p, .com-related-catch, .com-post-tags li, '
                          '.com-comments strong, .com-comments span, .com-actions button')
    font_sizes = '(items) => items.map(item => parseFloat(getComputedStyle(item).fontSize))'
    standard = scaled.evaluate_all(font_sizes)
    byline = post.locator('.com-name > strong, .com-name time')
    byline_sizes = byline.evaluate_all(font_sizes)
    assert len(standard) == 10
    for label, scale in [('大', 115), ('特大', 130)]:
        font.click()
        expect(font).to_have_text('字體 A · ' + label)
        assert page.evaluate("localStorage.getItem('hkf-text-size')") == f'{scale}%'
        sizes = scaled.evaluate_all(font_sizes)
        assert all(abs(new - old * scale / 100) < 0.02 for old, new in zip(standard, sizes))
        assert byline.evaluate_all(font_sizes) == byline_sizes
    for width in (360, 390):
        page.set_viewport_size({'width': width, 'height': 844})
        all_box, mine_box, font_box = [
            button.bounding_box() for button in (filters.get_by_role('button', name='全部'),
                                                  filters.get_by_role('button', name='我的'), font)]
        assert all_box['y'] == mine_box['y'] == font_box['y']
        first_gap = mine_box['x'] - all_box['x'] - all_box['width']
        second_gap = font_box['x'] - mine_box['x'] - mine_box['width']
        assert first_gap > 0 and abs(first_gap - second_gap) < 0.1
        assert font_box['x'] + font_box['width'] <= width
        assert font.evaluate('button => button.scrollWidth <= button.clientWidth')
    copy.scroll_into_view_if_needed()
    round4_shot('03-feed-extra-large')
    zoom = page.locator('#photo-zoom.show.pz-user-photo')
    active_photo = zoom.locator('.pz-track > [aria-hidden="false"] img')
    for index, photo in enumerate(post.locator('.com-post-photos img').all()):
        assert context_menu_blocked(photo)
        photo.click()
        enlarged = active_photo
        expect(enlarged).to_have_attribute('src', photo.get_attribute('src'))
        expect(enlarged).to_be_visible()
        assert enlarged.evaluate("""async image => {
          await image.decode();
          const box = image.getBoundingClientRect();
          return getComputedStyle(image).objectFit === 'contain' &&
            box.width > 0 && box.height > 0 &&
            Math.abs(box.width - box.height * image.naturalWidth / image.naturalHeight) < 1 &&
            box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight;
        }""")
        assert context_menu_blocked(enlarged)
        enlarged.click()
        expect(enlarged).to_be_visible()
        if index == 0:
            round4_shot('04-photo-fullscreen')
        zoom.locator('.pz-backdrop').click(position={'x': 4, 'y': 4})
        expect(zoom).to_have_count(0)
    page.evaluate("showScoreCardSaveFallback('/photos/黃腳鱲.webp')")
    save_fallback = page.get_by_role('dialog', name='儲存成績卡圖片')
    expect(save_fallback.get_by_text('長按下面張圖片', exact=False)).to_be_visible()
    assert not context_menu_blocked(save_fallback.locator('img'))
    save_fallback.get_by_role('button', name='關閉').click()
    expect(post.get_by_text('西貢')).to_have_count(0)
    expect(post.locator('.com-related-catch > div')).to_have_text(facts)
    expect(post.locator('.com-post-tags li')).to_have_text(['#' + tag for tag in selected_tags])
    check_catch_colors(post)
    copy.evaluate("element => element.scrollIntoView({block: 'center', behavior: 'instant'})")
    assert copy.evaluate("""element => {
      const catchBox = element.querySelector('.com-related-catch').getBoundingClientRect();
      const tagsBox = element.querySelector('.com-post-tags').getBoundingClientRect();
      return catchBox.top >= 0 &&
        tagsBox.bottom <= document.querySelector('#bottom-nav').getBoundingClientRect().top;
    }""")
    round4_shot('05-catch-colors')
    writes, photos = page.evaluate('[postWrites, photoWrites]')
    assert len(writes) == 1
    assert [item['width'] for item in photos] == [22, 23]
    assert writes[0] == {
        'p_id': writes[0]['p_id'], 'p_category': '釣魚交流', 'p_body': '示範動態\n記錄今日收穫',
        'p_photo_paths': [item['path'] for item in photos], 'p_catch': CATCH_ID, 'p_area': None,
        'p_tags': selected_tags, 'p_only_me': True
    }
    assert all('/' + writes[0]['p_id'] + '_' in item['path'] for item in photos)
    community.get_by_role('button', name='全部', exact=True).click()
    expect(community.locator('[data-post-id]')).to_have_count(2)
    expect(legacy).to_be_visible()
    expect(font).to_have_text('字體 A · 特大')
    assert font.get_attribute('aria-pressed') is None
    assert community.locator('.com-body').evaluate(
        "body => body.style.getPropertyValue('--hkf-text-scale')") == '1.3'
    assert page.evaluate('feedCalls.map(call => call.p_mine)') == [False, True, False]

    legacy_text = community.locator('[data-post-id="demo-legacy-catch"] .com-post-copy > :is(.com-related-catch, p)')
    expect(legacy_text).to_have_count(2)
    extra_large = legacy_text.evaluate_all(font_sizes)
    tabs = community.get_by_role('group', name='釣港圈分頁')
    tabs.get_by_role('button', name='釣友故事', exact=True).click()
    expect(filters).to_have_count(0)
    tabs.get_by_role('button', name='動態', exact=True).click()
    expect(font).to_have_text('字體 A · 特大')
    expect(legacy_text).to_have_count(2)
    assert legacy_text.evaluate_all(font_sizes) == extra_large
    font.click()
    expect(font).to_have_text('字體 A · 標準')
    assert page.evaluate("localStorage.getItem('hkf-text-size')") == '100%'
    legacy_standard = legacy_text.evaluate_all(font_sizes)
    assert all(abs(new - old * 1.3) < 0.02 for old, new in zip(legacy_standard, extra_large))

    entry.click()
    panel.locator('input[type=file]').set_input_files({
        'name': '示範損壞相片.heic', 'mimeType': 'image/heic', 'buffer': b'invalid image'
    })
    select_demo_tag(panel)
    panel.get_by_role('button', name='預覽', exact=True).click()
    panel.get_by_role('button', name='確認發佈').click()
    expect(panel.get_by_role('alert')).to_contain_text('呢張相讀唔到（可能係 HEIC 格式）')
    assert page.evaluate('[photoWrites.length, postWrites.length]') == [2, 1]
    panel.get_by_role('button', name='返回').click()
    panel.get_by_role('button', name='返回').click()

    entry.click()
    panel.get_by_role('textbox', name='動態內容').fill('示範純文字動態')
    select_demo_tag(panel)
    panel.get_by_role('button', name='預覽', exact=True).click()
    expect(panel.get_by_text('公開', exact=True)).to_have_count(0)
    page.evaluate('window.missingPublishRpc = true')
    panel.get_by_role('button', name='確認發佈').click()
    expect(panel.get_by_role('alert')).to_have_text('動態發佈服務暫未就緒，請稍後再試。')
    page.evaluate('window.missingPublishRpc = false; window.falsePublishResult = true')
    panel.get_by_role('button', name='確認發佈').click()
    expect(panel.get_by_role('alert')).to_have_text('呢項內容暫時未能使用。')
    page.evaluate('window.falsePublishResult = false')
    panel.get_by_role('button', name='確認發佈').click()
    expect(post.get_by_text('示範純文字動態')).to_be_visible()
    assert page.evaluate('[postWrites[1].p_photo_paths, postWrites[1].p_area, postWrites[1].p_category]') == [[], None, '釣魚日常']
    page.evaluate('seedPrivatePosts()')
    community.get_by_role('button', name='我的', exact=True).click()
    expect(community.locator('[data-post-id]')).to_have_count(20)
    expect(community.get_by_text('示範純文字動態')).to_have_count(0)
    community.get_by_role('button', name='睇更多動態').click()
    expect(community.get_by_text('示範純文字動態')).to_be_visible()
    assert page.evaluate('feedCalls.at(-1).p_mine && feedCalls.at(-1).p_before_id') == 'demo-private-0'
    community.get_by_role('button', name='全部', exact=True).click()
    expect(community.locator('[data-post-id]')).to_have_count(3)
    expect(community.get_by_text('示範純文字動態')).to_be_visible()
    assert page.evaluate('signedBatches[0]') == {'paths': writes[0]['p_photo_paths'], 'seconds': 600}

    entry.click()
    panel.get_by_role('textbox', name='動態內容').fill('示範四張大相')
    panel.locator('input[type=file]').set_input_files(list(large_demo_photos()))
    expect(panel.locator('figure img')).to_have_count(4)
    select_demo_tag(panel)
    panel.get_by_role('button', name='預覽', exact=True).click()
    panel.locator('figure img').evaluate_all('(images) => Promise.all(images.map(image => image.decode()))')
    shot('03b-preview-wide')
    panel.get_by_role('button', name='確認發佈').click()
    expect(panel).to_have_count(0, timeout=15000)
    expect(post.get_by_text('示範四張大相')).to_be_visible()
    post.scroll_into_view_if_needed()
    check_feed_photos(post.locator('.com-post-photos'), '4')
    shot('04b-published-wide')
    expect(post.locator('.com-post-photos img')).to_have_count(4)
    writes, photos = page.evaluate('[postWrites.slice(2), photoWrites.slice(2)]')
    assert len(writes) == 1 and len(photos) == 4
    assert writes[0]['p_photo_paths'] == [photo['path'] for photo in photos]
    assert all(max(photo['width'], photo['height']) <= 1920 and
               0 < photo['size'] <= 5 * 1024**2 for photo in photos)

    page.evaluate('seedPhotoPosts()')
    tabs = community.get_by_role('group', name='釣港圈分頁')
    tabs.get_by_role('button', name='釣友故事').click()
    tabs.get_by_role('button', name='動態', exact=True).click()
    for number, layout in enumerate(('1-landscape', '1-portrait', '2', '3', '4'), start=3):
        tiles = community.locator(f'[data-post-id="demo-photos-{layout}"] .com-post-photos')
        check_feed_photos(tiles, layout)
        tiles.evaluate("el => el.scrollIntoView({block:'center', behavior:'instant'})")
        V1['round6_shot'](page, f'{number:02d}-photos-{layout}')

    landscape = community.locator('[data-post-id="demo-legacy-catch"]')
    portrait = community.locator('[data-post-id="demo-legacy-portrait"]')
    for legacy_card, layout in [(landscape, '1-landscape'), (portrait, '1-portrait')]:
        check_feed_photos(legacy_card.locator('.com-photos-1'), layout)
        expect(legacy_card.locator('.com-post-copy > strong')).to_have_count(0)
        expect(legacy_card.locator('.com-meta')).to_contain_text(' · 西貢')
        expect(legacy_card.locator('.com-related-catch strong')).to_have_text(['魚種：', '重量：', '長度：'])
        assert legacy_card.locator('.com-related-catch strong').evaluate_all("""labels => {
          const probe = document.createElement('span');
          probe.style.color = 'var(--ui-accent-label)';
          labels[0].parentElement.appendChild(probe);
          const match = labels.every(label => getComputedStyle(label).color === getComputedStyle(probe).color);
          probe.remove();
          return match && labels.every(label => getComputedStyle(label).color !== 'rgb(255, 255, 255)');
        }""")

    direct = community.locator('[data-post-id="demo-photos-3"]')
    markup = 'labels => labels.map(label => label.outerHTML)'
    assert landscape.locator('.com-related-catch strong').evaluate_all(markup) == direct.locator(
        '.com-related-catch strong').evaluate_all(markup)
    three = direct.locator('.com-photos-3')
    three.evaluate("el => el.scrollIntoView({block:'center', behavior:'instant'})")
    V1['round7_shot'](page, '02-catch-share-3photos')

    images = tiles.locator('img')
    second = tiles.locator('button').nth(1)
    second.click()
    page_number = zoom.locator('.pz-page')
    track = zoom.locator('.pz-track')
    expect(page_number).to_have_text('2 / 4')
    expect(page_number).to_have_attribute('aria-live', 'polite')
    expect(active_photo).to_have_attribute('src', images.nth(1).get_attribute('src'))
    V1['round6_shot'](page, '08-fullscreen-viewer')
    width = track.evaluate('element => element.clientWidth')

    gallery_touch(zoom, 'start')
    gallery_touch(zoom, 'move', -70, 105)
    assert abs(track_offset(track) + width) < 1
    gallery_touch(zoom, 'end', -70, 105)
    expect(page_number).to_have_text('2 / 4')

    gallery_touch(zoom, 'start')
    gallery_touch(zoom, 'move', -140)
    expect(track).to_have_css('transition-duration', '0s')
    assert abs(track_offset(track) + width + 140) < 1
    assert zoom.locator('.pz-gallery').evaluate("""gallery => {
      const {left, right} = gallery.getBoundingClientRect();
      return left === 0 && right === window.innerWidth;
    }""")
    assert zoom.locator('.pz-track > div').nth(2).evaluate("""slide => {
      const box = slide.querySelector('img').getBoundingClientRect();
      const viewport = slide.closest('.pz-gallery').getBoundingClientRect();
      return box.left < viewport.right && box.right > viewport.left;
    }""")
    V1['round7_shot'](page, '03-viewer-midswipe')
    gallery_touch(zoom, 'end', -140)
    # A compatibility click after dragging across an empty part of the viewer must be ignored.
    zoom.locator('.pz-backdrop').dispatch_event('click')
    expect(zoom).to_be_visible()
    expect(track).to_have_css('transition-duration', '0.25s')
    expect(page_number).to_have_text('3 / 4')
    page.wait_for_function("width => Math.abs(new DOMMatrixReadOnly(getComputedStyle(document.querySelector('.pz-track')).transform).m41 + 2 * width) < 1", arg=width)

    gallery_touch(zoom, 'start')
    gallery_touch(zoom, 'move', -24)
    assert abs(track_offset(track) + 2 * width + 24) < 1
    gallery_touch(zoom, 'end', -24)
    expect(page_number).to_have_text('3 / 4')
    page.wait_for_function("width => Math.abs(new DOMMatrixReadOnly(getComputedStyle(document.querySelector('.pz-track')).transform).m41 + 2 * width) < 1", arg=width)

    zoom.get_by_role('button', name='下一張').click()
    expect(track).to_have_css('transition-duration', '0.25s')
    expect(page_number).to_have_text('4 / 4')
    expect(active_photo).to_have_attribute('alt', '動態相片 4')
    assert context_menu_blocked(active_photo)
    if page.evaluate("CSS.supports('-webkit-touch-callout', 'none')"):
        expect(active_photo).to_have_css('-webkit-touch-callout', 'none')
    gallery_touch(zoom, 'start')
    gallery_touch(zoom, 'move', -120)
    assert abs(track_offset(track) + 3 * width + 42) < 1
    gallery_touch(zoom, 'end', -120)
    page.keyboard.press('ArrowRight')
    expect(page_number).to_have_text('4 / 4')

    page.emulate_media(reduced_motion='reduce')
    page.keyboard.press('ArrowLeft')
    expect(page_number).to_have_text('3 / 4')
    assert track.evaluate('el => el.style.transition') == 'none'
    assert abs(track_offset(track) + 2 * width) < 1
    zoom.get_by_role('button', name='上一張').click()
    expect(page_number).to_have_text('2 / 4')
    # A short, fast swipe still advances under reduced motion.
    zoom.evaluate("""viewer => {
      const image = viewer.querySelector('.pz-track > [aria-hidden="false"] img');
      for (const [phase, x] of [['start', 180], ['end', 220]]) {
        const touch = new Touch({identifier: 1, target: image, clientX: x, clientY: 350});
        image.dispatchEvent(new TouchEvent('touch' + phase, {
          bubbles: true, touches: phase === 'start' ? [touch] : [], changedTouches: [touch]
        }));
      }
    }""")
    expect(page_number).to_have_text('1 / 4')
    gallery_touch(zoom, 'start')
    gallery_touch(zoom, 'move', 120)
    assert abs(track_offset(track) - 42) < 1
    gallery_touch(zoom, 'end', 120)
    page.keyboard.press('ArrowLeft')
    expect(page_number).to_have_text('1 / 4')
    active_photo.click()
    expect(zoom).to_be_visible()
    page.mouse.click(5, 5)
    expect(zoom).to_have_count(0)
    expect(second).to_be_focused()
    page.emulate_media(reduced_motion='no-preference')

    for single in [landscape.locator('button[data-com-action="zoom-photo"]'),
                   portrait.locator('button[data-com-action="zoom-photo"]')]:
        single.click()
        expect(zoom.locator(':scope > img')).to_be_visible()
        expect(zoom.locator('.pz-track, .pz-step, .pz-page')).to_have_count(0)
        page.keyboard.press('Escape')
        expect(zoom).to_have_count(0)
        expect(single).to_be_focused()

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
