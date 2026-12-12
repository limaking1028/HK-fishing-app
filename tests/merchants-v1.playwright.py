"""Merchant directory and admin flows with no live Supabase requests."""
from functools import partial
from http.server import ThreadingHTTPServer
import os
from pathlib import Path
import re
import runpy
from threading import Thread
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect, sync_playwright


V218 = runpy.run_path(str(Path(__file__).with_name('app-v218-post-trip.playwright.py')))
P2 = V218['P2']
ROOT = P2['ROOT']
APP_ROOT = V218['APP_ROOT']
SHOTS = os.getenv('MERCHANTS_SHOTS')
MESSENGER = 'https://m.me/61595029872121'
BOAT_SAFETY = (
    '⚠️ 出海安全：釣港只提供船家資料，唔參與預約或收費。'
    '出海前請向船家確認船隻牌照、保險同救生衣；天文台發出強風或颱風信號時請勿出海。'
)
SHOP = {
    'id': 'fixture-shop', 'type': 'shop', 'is_active': True, 'is_featured': True,
    'name': '測試用漁具店', 'region': '西貢', 'address': '西貢測試街 1 號',
    'hours': '星期一至六 10:00–19:00', 'whatsapp': '+852 0000 0000',
    'offer_text': '已包\n優惠詳情請向商戶查詢', 'tags': ['釣具', '魚餌', '優惠', '尊享商戶', '推薦商戶'],
    'created_at': '2026-11-15', 'photo_url': None,
    'facebook_url': 'https://www.facebook.com/fixture-shop',
    'instagram_url': 'https://www.instagram.com/fixture-shop/',
    'specialties': ['磯釣', '魚餌'], 'price_from': 999,
    'updated_at': '2026-11-15T20:00:00Z',
}
BOAT_INFO = (
    '🚤 船隻\n・最多 8 人\n\n'
    '💰 收費\n參考價錢（每位或包船）：\n青馬一帶 500一位\n・每位 $1,200 起\n\n'
    '  收費（參考價錢）：\n・詳情請向船家查詢\n\n'
    '📍 上落船地點\n・西貢碼頭\n\n'
    '　上落船時間 ：\n・早上 8 點出發，下晝 4 點回程\n\n'
    '🗺釣點:\n・西貢附近水域\n\n'
    '✅️ 已包\n・救生衣同魚餌\n\n'
    '🧳 自備\n・釣竿同飲用水\n\n'
    '其他船家資料\n'
    '<script>window.merchantNoteScriptRan = true</script>\n'
    '請提早預約。\n歡迎查詢！\n要帶水?\n'
    '• 短項目\n· 短項目\n‧ 短項目\n● 短項目\n▪ 短項目\n◦ 短項目\n‣ 短項目\n'
    '* 短項目\n- 短項目\n– 短項目\n— 短項目\n－ 短項目\n1. 救生衣\n2、魚餌\n3) 飲用水\n'
    '隔行\n\n・下一段\n'
    '👩‍👩‍👧‍👦一二三四五六七八九十甲\n'
    '👩‍👩‍👧‍👦一二三四五六七八九十甲乙\n'
    '<b>x</b>\n額滿即止'
)
BOAT = {
    'id': 'fixture-boat', 'type': 'boat', 'is_active': True, 'name': '測試用船家',
    'region': '西貢', 'departure_pier': '西貢碼頭', 'methods': ['船釣'], 'created_at': '2026-11-14',
    'price_from': 1200, 'capacity': 8, 'trip_types': ['即日艇釣', '夜釣'], 'specialties': ['路亞'],
    'facebook_url': 'http://example.com/boat', 'instagram_url': 'https://www.instagram.com/fixture-boat/',
    'offer_text': BOAT_INFO,
    'whatsapp': '+852 0000 0000', 'updated_at': '2026-11-15T20:00:00Z',
}
PUBLIC_FIXTURE = """
() => {
  window.merchantRows = [];
  window.merchantQueries = [];
  const from = sb.from;
  sb.from = table => {
    if (table !== 'merchants') return from(table);
    const filters = {}, order = [];
    const query = {
      select(fields) { window.merchantFields = fields; return query; },
      eq(field, value) { filters[field] = value; return query; },
      order(field, options) { order.push([field, options?.ascending !== false]); return query; },
      async range(start, end) {
        merchantQueries.push({filters, order});
        if (window.merchantSchemaV1 && merchantFields.includes('facebook_url')) return {error: {code: '42703'}};
        if (window.merchantReadError) return {error: {code: window.merchantReadError}};
        const data = merchantRows.filter(row => Object.entries(filters).every(([k, v]) => row[k] === v))
          .sort((a, b) => {
            for (const [key, asc] of order) {
              const result = String(a[key]).localeCompare(String(b[key]), 'en');
              if (result) return asc ? result : -result;
            }
            return 0;
          }).slice(start, end + 1);
        return {data};
      }
    };
    return query;
  };
}
"""
ADMIN_FIXTURE = """
window.adminMerchantRows = [];
window.adminMerchantUploads = [];
window.adminMerchantDeletes = [];
window.supabase = {createClient: (url) => ({
  auth: {getSession: async () => ({data: {session: {user: {id: 'fixture-admin'}}}})},
  rpc: async name => ({data: name === 'is_admin' ? true : {}}),
  from(table) {
    if (table !== 'merchants') throw Error('Unexpected table ' + table);
    let edit, payload;
    const filters = {};
    const query = {
      select: () => query, order: () => query,
      range: async (start, end) => ({data: structuredClone(adminMerchantRows.slice(start, end + 1))}),
      eq: (field, value) => { filters[field] = value; return query; },
      insert: data => { payload = data; return query; },
      update: data => { edit = true; payload = data; return query; },
      async single() {
        if (!edit) {
          if (adminMerchantRows.some(row => row.id === payload.id)) return {error: {code: '23505'}, status: 409};
          adminMerchantRows.push({updated_at: '2026-11-15T20:00:00Z', ...payload});
          return {data: {id: payload.id}, status: 201};
        }
        const row = adminMerchantRows.find(row => Object.entries(filters).every(([k, v]) => row[k] === v));
        if (!row) return {error: {code: 'PGRST116'}, status: 406};
        Object.assign(row, payload, {updated_at: new Date(Date.parse(row.updated_at) + 1000).toISOString()});
        return {data: {id: row.id}, status: 200};
      }
    };
    return query;
  },
  storage: {from: bucket => ({
    upload: async (path, file, options) => {
      adminMerchantUploads.push({bucket, path, type: options.contentType});
      return {data: {path}};
    },
    getPublicUrl: path => ({data: {publicUrl: url + '/storage/v1/object/public/' + bucket + '/' + path}}),
    remove: async paths => { adminMerchantDeletes.push(...paths); return {data: paths}; }
  })}
})};
"""


def shot(page, name):
    if SHOTS:
        folder = Path(SHOTS)
        folder.mkdir(parents=True, exist_ok=True)
        expect(page.locator('.view.active.fade-in')).to_have_count(0)
        page.screenshot(path=folder / f'{name}-390x844.png', animations='disabled', scale='css')


def check_action_grid(directory, columns, rows, *, single_line=False):
    actions = directory.locator('.mer-actions > a')
    expect(actions).to_have_count(columns * rows)
    boxes = [action.bounding_box() for action in actions.all()]
    for size in ('width', 'height'):
        values = [box[size] for box in boxes]
        assert max(values) - min(values) <= 1, boxes
    for row in range(rows):
        for column in range(columns):
            box = boxes[row * columns + column]
            assert abs(box['x'] - boxes[column]['x']) <= 1, boxes
            assert abs(box['y'] - boxes[row * columns]['y']) <= 1, boxes
    assert all(boxes[i]['x'] < boxes[i + 1]['x'] for i in range(columns - 1)), boxes
    if rows > 1:
        assert boxes[columns]['y'] >= boxes[0]['y'] + boxes[0]['height'], boxes
    assert actions.evaluate_all("""links => links.every(link => {
        const range = document.createRange();
        range.selectNodeContents(link);
        const box = link.getBoundingClientRect();
        return [...range.getClientRects()].every(text =>
            text.left >= box.left - 1 && text.right <= box.right + 1 &&
            text.top >= box.top - 1 && text.bottom <= box.bottom + 1);
    })""")
    if single_line:
        for action in actions.all():
            actual, one_line, line_count = action.evaluate("""link => {
                const range = document.createRange();
                range.selectNodeContents(link);
                const lineCount = range.getClientRects().length;
                const actual = link.scrollHeight;
                const original = link.style.whiteSpace;
                link.style.whiteSpace = 'nowrap';
                const oneLine = link.scrollHeight;
                link.style.whiteSpace = original;
                return [actual, oneLine, lineCount];
            }""")
            assert actual <= one_line + 1 and line_count == 1, (action.inner_text(), actual, one_line, line_count)


def check_directory(browser, origin):
    def offline(page):
        V218['configure_ios'](page)
        page.route('https://unpkg.com/**', lambda route: route.abort())
        page.route('**/storage/v1/object/public/merchant-photos/fixture-*.webp',
                   lambda route: route.fulfill(path=ROOT / 'assets' /
                                               route.request.url.split('/')[-1].replace('fixture-', 'merchant-entry-'),
                                               content_type='image/webp'))
        page.route('**/storage/v1/object/public/merchant-photos/missing.webp',
                   lambda route: route.fulfill(status=404, body=''))

    page, check = P2['make_page'](browser, origin, (390, 844), logged_in=False,
                                  configure=offline)
    page.get_by_role('button', name='唔登入，先睇潮汐同天氣 →').click()
    home = P2['active_view'](page, 'home')
    page.evaluate(PUBLIC_FIXTURE)
    home.get_by_role('button', name='漁具店・船家', exact=True).click()
    directory = P2['active_view'](page, 'shops')
    title = page.locator('#header-title')
    back = directory.get_by_role('button', name='‹ 返回')
    shop = directory.get_by_role('button', name='漁具店', exact=True)
    boat = directory.get_by_role('button', name='船家', exact=True)
    search = directory.get_by_role('searchbox')
    viewer = page.get_by_role('dialog', name='商戶相片')
    close = viewer.get_by_role('button', name='關閉')
    body = page.locator('body')
    app = page.locator('#app')

    def open_photo(name, *, empty_alt=False):
        trigger = directory.get_by_role('button', name=f'放大相片：{name}')
        trigger.scroll_into_view_if_needed()
        photo = trigger.locator('img')
        assert photo.evaluate('img => img.decode().then(() => img.naturalWidth > 0)')
        if empty_alt:
            photo.evaluate("img => img.alt = ''")
        trigger.tap()
        expect(viewer).to_be_visible()
        expect(viewer).to_have_attribute('aria-modal', 'true')
        expect(app).to_have_attribute('aria-hidden', 'true')
        expect(body).to_have_class(re.compile(r'\bphoto-zoom-open\b'))
        expect(body).to_have_css('overflow', 'hidden')
        expect(page.locator('#main')).to_have_css('overflow', 'hidden')
        expect(viewer.get_by_role('img')).to_have_css('object-fit', 'contain')
        expect(viewer.get_by_role('img')).to_have_css('touch-action', 'pinch-zoom')
        expect(viewer.get_by_role('img')).to_have_attribute('alt', '商戶相片' if empty_alt else name)
        expect(close).to_have_text('✕')
        expect(close).to_be_focused()
        expect(close).to_have_css('box-shadow', 'none')
        return trigger

    def expect_viewer_closed():
        expect(page.locator('#photo-zoom')).to_be_hidden()
        expect(body).not_to_have_class(re.compile(r'\bphoto-zoom-open\b'))
        expect(app).not_to_have_attribute('aria-hidden', 'true')
    expect(title).to_have_text('漁具店・船家')
    expect(directory.locator('.mer-hero')).to_have_count(0)
    expect(shop).to_be_visible()
    expect(boat).to_be_visible()
    shop_box = shop.bounding_box()
    boat_box = boat.bounding_box()
    assert shop_box and boat_box
    assert abs(shop_box['y'] - boat_box['y']) < 1
    assert shop_box['x'] + shop_box['width'] < boat_box['x']
    assert abs(shop_box['width'] - boat_box['width']) < 1
    expect(search).to_have_count(0)
    assert 260 <= shop_box['height'] <= 300
    assert abs(shop_box['height'] - boat_box['height']) < 1
    for card, kind in ((shop, 'shop'), (boat, 'boat')):
        expect(card).not_to_contain_text('›')
        photo = card.locator('img')
        expect(photo).to_have_attribute('src', f'./assets/merchant-entry-{kind}.webp')
        expect(photo).to_have_css('object-fit', 'cover')
        assert photo.evaluate('img => img.decode().then(() => img.naturalWidth > 0)')
    assert page.evaluate("""() => {
        const scene = getComputedStyle(document.querySelector('#app'), '::before');
        return scene.position === 'fixed' && scene.backgroundImage.includes('merchant-bg.webp')
            && scene.backgroundSize.includes('cover');
    }""")
    assert page.evaluate("""async () => {
        const image = new Image();
        image.src = './assets/merchant-bg.webp';
        await image.decode();
        return image.naturalWidth > 0;
    }""")
    expect(directory).not_to_contain_text('精選商戶')
    expect(directory).not_to_contain_text('最新優惠')
    expect(page.locator('#header img, #header svg')).to_have_count(0)
    shot(page, 'entry')

    def expect_recruitment():
        expect(directory.get_by_role('heading', name='招募中')).to_be_visible()
        link = directory.get_by_role('link', name='免費登記做商戶')
        expect(link).to_have_attribute('href', MESSENGER)
        expect(link).to_have_attribute('target', '_blank')
        expect(link).to_have_attribute('rel', 'noopener')
        expect(search).to_have_count(0)

    shop.click()
    expect(title).to_have_text('漁具店')
    chip_group = directory.get_by_role('group', name='地區')
    chips = chip_group.get_by_role('button')
    expect(chips).to_have_text(['全部', '香港島', '九龍', '新界', '西貢', '屯門'])
    expect(chip_group).to_have_css('overflow-x', 'auto')
    assert chips.evaluate_all('buttons => new Set(buttons.map(button => button.offsetTop)).size === 1')
    expect(chips.first).to_have_attribute('aria-pressed', 'true')
    chips.last.click()
    expect(chips.last).to_have_attribute('aria-pressed', 'true')
    assert chip_group.evaluate('group => group.scrollLeft > 0')
    chips.first.click()
    expect(chips.first).to_have_attribute('aria-pressed', 'true')
    expect_recruitment()
    shot(page, 'shop-empty')
    back.click()
    boat.click()
    expect(title).to_have_text('船家')
    expect(directory.get_by_role('combobox')).to_have_count(0)
    expect_recruitment()
    shot(page, 'boat-empty')
    back.click()

    page.evaluate("window.merchantReadError = 'PGRST205'")
    shop.click()
    expect_recruitment()
    back.click()
    page.evaluate("window.merchantReadError = 'unavailable'")
    shop.click()
    retry = directory.get_by_role('button', name='再試一次')
    expect(retry).to_be_visible()
    page.evaluate("delete window.merchantReadError")
    retry.click()
    expect_recruitment()
    back.click()

    photo_base = page.evaluate('SB_URL') + '/storage/v1/object/public/merchant-photos/'
    page.evaluate('rows => merchantRows = rows', [
        dict(SHOP, id='older', name='測試舊商戶', created_at='2026-11-01', photo_url=photo_base + 'missing.webp'),
        dict(SHOP, id='inactive', name='已停用商戶', is_active=False),
        dict(BOAT, photo_url=photo_base + 'fixture-boat.webp'), SHOP,
        dict(SHOP, id='other-region', region='九龍', name='九龍測試商戶', address=None,
             photo_url=photo_base + 'fixture-shop.webp'),
        {'id': 'boat-other', 'type': 'boat', 'is_active': True, 'name': '第二艘測試船家',
         'region': '屯門', 'departure': '屯門碼頭', 'methods': ['拖釣'], 'created_at': '2026-11-14'},
    ])
    page.evaluate('window.merchantSchemaV1 = true')
    shop.click()
    expect(directory.locator('.mer-card')).to_have_count(3)
    assert 'facebook_url' not in page.evaluate('merchantFields')
    back.click()
    page.evaluate('delete window.merchantSchemaV1')

    shop.click()
    expect(directory.locator('.mer-card')).to_have_count(3)
    shop_query = page.evaluate('merchantQueries.at(-1)')
    assert shop_query['filters'] == {'type': 'shop', 'is_active': True}
    assert shop_query['order'] == [['region', True], ['created_at', False], ['id', True]]
    assert 'is_featured' not in page.evaluate('merchantFields')
    assert {'facebook_url', 'instagram_url', 'specialties', 'updated_at'} <= set(page.evaluate("merchantFields.split(',')"))
    expect(search).to_have_count(0)
    directory.get_by_role('button', name='西貢', exact=True).click()
    expect(directory.locator('.mer-card h2')).to_have_text(['測試用漁具店', '測試舊商戶'])
    expect(directory.get_by_text('釣具', exact=True).first).to_be_visible()
    expect(directory.get_by_text('尊享商戶', exact=True)).to_have_count(0)
    expect(directory.get_by_text('推薦商戶', exact=True)).to_have_count(0)
    expect(directory.locator('.mer-card-photo').first).to_have_attribute('src', './assets/merchant-placeholder.webp')
    expect(directory.locator('.mer-card-photo').nth(1)).to_have_attribute('src', './assets/merchant-placeholder.webp')
    expect(directory.get_by_role('button', name='放大相片', exact=False)).to_have_count(0)
    shot(page, 'shop-list')
    directory.get_by_role('button', name='查看詳情').first.click()
    expect(title).to_have_text(SHOP['name'])
    for text in ('地區', SHOP['region'], '地址', SHOP['address'], '營業時間', SHOP['hours'], '主打'):
        expect(directory.get_by_text(text, exact=True)).to_be_visible()
    expect(directory.locator('.mer-detail .mer-tags li')).to_have_text(['磯釣', '魚餌'])
    expect(directory.locator('.mer-updated')).to_have_text('資料最後更新：2026-11-16')
    for text in ('優惠', '參考價', SHOP['whatsapp'], '推薦商戶'):
        expect(directory.get_by_text(text, exact=True)).to_have_count(0)
    shop_note = directory.locator('.mer-detail-note')
    shop_note_title = shop_note.get_by_role('heading', name='店舖資料')
    expect(shop_note_title).to_be_visible()
    expect(shop_note_title).to_have_css('color', 'rgb(255, 209, 102)')
    expect(shop_note.locator('p')).to_have_text(SHOP['offer_text'])
    expect(shop_note.locator('.mer-note-heading')).to_have_count(0)
    expect(directory.locator('.mer-safety')).to_have_count(0)
    expect(directory.get_by_text(BOAT_SAFETY, exact=True)).to_have_count(0)
    expect(directory.locator('.mer-detail-text:has(dl + .mer-detail-note) + .mer-actions')).to_have_count(1)
    expect(directory.get_by_role('button', name='放大相片', exact=False)).to_have_count(0)
    expect(directory.get_by_role('link', name='WhatsApp')).to_have_attribute('href', 'https://wa.me/85200000000')
    expect(directory.get_by_role('link', name='Facebook', exact=True)).to_have_attribute('href', SHOP['facebook_url'])
    expect(directory.get_by_role('link', name='Instagram', exact=True)).to_have_attribute('href', SHOP['instagram_url'])
    maps = directory.get_by_role('link', name='店舖地址', exact=True)
    assert urlsplit(maps.get_attribute('href')).path == '/maps/search/'
    assert parse_qs(urlsplit(maps.get_attribute('href')).query) == {'api': ['1'], 'query': [SHOP['address']]}
    expect(directory.locator('iframe, .leaflet-container')).to_have_count(0)
    check_action_grid(directory, columns=2, rows=2)
    if SHOTS:
        directory.locator('.mer-actions').evaluate("actions => actions.scrollIntoView({block: 'center', behavior: 'instant'})")
        shot(page, 'shop-detail')
    back.click()
    expect(directory.get_by_role('button', name='西貢', exact=True)).to_have_attribute('aria-pressed', 'true')
    directory.get_by_role('button', name='九龍', exact=True).click()
    trigger = open_photo('九龍測試商戶', empty_alt=True)
    expect(title).to_have_text('漁具店')
    expect(viewer.locator('.pz-backdrop')).to_have_css('touch-action', 'none')
    assert viewer.locator('.pz-backdrop').evaluate(
        "el => !el.dispatchEvent(new Event('touchmove', {bubbles:true, cancelable:true}))")
    assert viewer.locator('img').evaluate(
        "el => el.dispatchEvent(new Event('touchmove', {bubbles:true, cancelable:true}))")
    viewer.get_by_role('img').tap()
    expect(viewer).to_be_visible()
    expect(close).not_to_be_focused()
    page.keyboard.press('Tab')
    expect(close).to_be_focused()
    expect(close).not_to_have_css('box-shadow', 'none')
    page.keyboard.press('Escape')
    expect_viewer_closed()
    expect(trigger).to_be_focused()
    directory.get_by_role('button', name='查看詳情').click()
    expect(title).to_have_text('九龍測試商戶')
    trigger = open_photo('九龍測試商戶')
    page.touchscreen.tap(10, 10)
    expect_viewer_closed()
    expect(trigger).to_be_focused()
    expect(directory.locator('.mer-actions > a')).to_have_text(['WhatsApp', 'Facebook', 'Instagram'])
    check_action_grid(directory, columns=3, rows=1, single_line=True)
    if SHOTS:
        directory.locator('.mer-actions').evaluate("actions => actions.scrollIntoView({block: 'center', behavior: 'instant'})")
        shot(page, 'shop-detail-three-actions')
    page.set_viewport_size({'width': 375, 'height': 844})
    check_action_grid(directory, columns=3, rows=1, single_line=True)
    page.set_viewport_size({'width': 320, 'height': 844})
    check_action_grid(directory, columns=3, rows=1)
    page.set_viewport_size({'width': 390, 'height': 844})
    back.click()
    back.click()

    boat.click()
    departure = directory.get_by_label('出發地點')
    method = directory.get_by_label('釣魚方式')
    expect(departure.locator('option')).to_have_text(['全部', '屯門碼頭', '西貢碼頭'])
    expect(method.locator('option')).to_have_text(['全部', '拖釣', '船釣'])
    departure.select_option('西貢碼頭')
    expect(directory.locator('.mer-card h2')).to_have_text(['測試用船家'])
    trigger = open_photo(BOAT['name'])
    expect(title).to_have_text('船家')
    shot(page, 'polish-viewer')
    close.tap()
    expect(viewer).to_be_hidden()
    expect(trigger).to_be_focused()
    directory.get_by_role('button', name='查看詳情').click()
    trigger = open_photo(BOAT['name'])
    close.tap()
    expect(trigger).to_be_focused()
    for text in ('參考價', '以船家報價為準', '出發碼頭', '西貢碼頭', '出海類型', '可坐 8 人'):
        expect(directory.get_by_text(text, exact=True)).to_be_visible()
    expect(directory.locator('.mer-detail dd').filter(has_text='每位 $1,200 起')).to_be_visible()
    expect(directory.locator('.mer-detail .mer-tags li')).to_have_text(['即日艇釣', '夜釣'])
    for text in ('地址', '營業時間', '主打'):
        expect(directory.get_by_text(text, exact=True)).to_have_count(0)
    expect(directory.get_by_role('link', name='Facebook', exact=True)).to_have_count(0)
    expect(directory.get_by_role('link', name='Instagram', exact=True)).to_have_attribute('href', BOAT['instagram_url'])
    expect(directory.get_by_role('link', name='店舖地址', exact=True)).to_have_count(0)
    check_action_grid(directory, columns=2, rows=1)
    boat_note = directory.locator('.mer-detail-note')
    boat_note_title = boat_note.get_by_role('heading', name='船家資料')
    expect(boat_note_title).to_be_visible()
    expect(boat_note_title).to_have_css('color', 'rgb(255, 255, 255)')
    boat_note_text = boat_note.locator('p')
    expect(boat_note_text).to_have_css('white-space', 'pre-line')
    expect(boat_note_text).to_have_css('overflow-wrap', 'anywhere')
    assert boat_note_text.text_content() == BOAT_INFO.replace(
        '💰 收費\n', '💰 收費（參考價錢）\n'
    ).replace('  收費（參考價錢）：\n', '💰 收費（參考價錢）\n')
    headings = boat_note.locator('.mer-note-heading')
    expect(headings).to_have_text([
        '🚤 船隻', '💰 收費（參考價錢）', '💰 收費（參考價錢）', '📍 上落船地點',
        '上落船時間 ：', '🗺釣點:', '✅️ 已包', '🧳 自備', '其他船家資料',
    ])
    for text in ('參考價錢（每位或包船）：', '青馬一帶 500一位', '👩‍👩‍👧‍👦一二三四五六七八九十甲', '<b>x</b>'):
        expect(headings.filter(has_text=text)).to_have_count(0)
    expect(boat_note.locator('.mer-note-heading:not(strong), p [role="heading"], p b, script')).to_have_count(0)
    assert page.evaluate('typeof window.merchantNoteScriptRan') == 'undefined'
    accents = directory.locator('.mer-detail-info dt, .mer-note-heading')
    for accent in accents.all():
        expect(accent).to_have_css('color', 'rgb(255, 209, 102)')
    page.evaluate("document.documentElement.classList.remove('ui-glass-strong')")
    for accent in accents.all():
        expect(accent).to_have_css('color', 'rgb(163, 63, 25)')
    page.evaluate("document.documentElement.classList.add('ui-glass-strong')")
    safety_note = directory.locator('p.mer-safety[role="note"]')
    expect(safety_note).to_be_visible()
    expect(safety_note).to_have_text(BOAT_SAFETY)
    expect(directory.locator('.mer-actions + .mer-safety + .mer-updated')).to_have_count(1)
    fields = directory.locator('.mer-detail-text dl')
    font = directory.get_by_role('button', name='字體 A', exact=False)
    def font_px(element):
        return element.evaluate('element => parseFloat(getComputedStyle(element).fontSize)')
    normal_note, normal_fields = font_px(boat_note_text), font_px(fields)
    assert font_px(boat_note_title) > normal_note
    expect(font).to_contain_text('標準')
    for level, scale in [('大', 1.15), ('特大', 1.30)]:
        font.click()
        expect(font).to_contain_text(level)
        assert abs(font_px(boat_note_text) - normal_note * scale) < 0.05
        assert abs(font_px(fields) - normal_fields * scale) < 0.05
    assert page.evaluate("(window.HKF?.local || localStorage).getItem('hkf-text-size')") == '130%'
    if SHOTS:
        font.evaluate("""button => {
            button.style.scrollMarginTop = '82px';
            button.scrollIntoView({block: 'start'});
            button.style.scrollMarginTop = '';
        }""")
        shot(page, 'polish-font-boat')
        boat_note.evaluate("note => note.scrollIntoView({block: 'start', behavior: 'instant'})")
        shot(page, 'boat-detail')
    back.click()
    expect(departure).to_have_value('西貢碼頭')
    method.select_option('拖釣')
    expect(directory.get_by_text('冇符合篩選嘅商戶')).to_be_visible()
    expect(directory.get_by_role('link', name='免費登記做商戶')).to_have_count(0)
    departure.select_option('')
    expect(directory.locator('.mer-card h2')).to_have_text(['第二艘測試船家'])
    directory.get_by_role('button', name='查看詳情').click()
    expect(font).to_contain_text('特大')
    expect(directory.get_by_text('屯門碼頭', exact=True)).to_be_visible()
    for text in ('參考價', '以船家報價為準', '出海類型', '載客量', '主打'):
        expect(directory.get_by_text(text, exact=True)).to_have_count(0)
    expect(directory.locator('.mer-updated, .mer-actions')).to_have_count(0)
    expect(boat_note).to_have_count(0)
    expect(safety_note).to_be_visible()
    expect(safety_note).to_have_text(BOAT_SAFETY)
    back.click()

    method.select_option('')
    departure.select_option('西貢碼頭')
    open_photo(BOAT['name'])
    directory.locator('.ui-view-back').evaluate('button => button.click()')
    expect_viewer_closed()
    boat.click()
    open_photo(BOAT['name'])
    page.evaluate("switchView('home')")
    expect_viewer_closed()
    page.wait_for_function('!history.state?.hkfSubview && !subviewBackPending')
    home.get_by_role('button', name='漁具店・船家', exact=True).click()
    boat.click()
    open_photo(BOAT['name'])
    page.evaluate('history.back()')
    expect(home).to_be_visible()
    expect_viewer_closed()
    home.get_by_role('button', name='漁具店・船家', exact=True).click()

    page.evaluate('row => merchantRows = Array.from({length: 19}, (_, i) => ({...row, id: String(i)}))', SHOP)
    shop.click()
    expect(directory.locator('.mer-card')).to_have_count(19)
    expect(search).to_have_count(0)
    back.click()
    page.evaluate('row => merchantRows.push(row)', dict(SHOP, id='twentieth', name='搜尋測試', region='九龍'))
    shop.click()
    expect(search).to_be_visible()
    directory.get_by_role('button', name='九龍', exact=True).click()
    expect(directory.locator('.mer-card')).to_have_count(1)
    expect(search).to_be_visible()
    search.fill('找不到')
    expect(directory.locator('.mer-card')).to_have_count(0)
    search.fill('搜尋測試')
    expect(directory.locator('.mer-card h2')).to_have_text(['搜尋測試'])
    back.click()
    back.click()
    P2['active_view'](page, 'home')
    page.reload()
    page.get_by_role('button', name='唔登入，先睇潮汐同天氣 →').click()
    page.evaluate(PUBLIC_FIXTURE)
    page.evaluate('row => merchantRows = [row]', SHOP)
    home.get_by_role('button', name='漁具店・船家', exact=True).click()
    shop.click()
    directory.get_by_role('button', name='查看詳情').click()
    expect(font).to_contain_text('特大')
    assert not check['errors'] and not check['supabase'], check
    page.context.close()


def check_admin(browser, origin):
    page = browser.new_page(viewport={'width': 390, 'height': 844}, service_workers='block')
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))

    def route_request(route):
        url = route.request.url
        if url.startswith(origin + '/'):
            return route.continue_()
        if urlsplit(url).hostname == 'cdn.jsdelivr.net' and '@supabase/supabase-js' in url:
            return route.fulfill(body=ADMIN_FIXTURE, content_type='application/javascript')
        if '/storage/v1/object/public/merchant-photos/' in url:
            return route.fulfill(path=ROOT / 'assets/merchant-placeholder.webp', content_type='image/webp')
        return route.abort()

    page.route('**/*', route_request)
    page.goto(origin + '/admin.html#merchants')
    panel = page.locator('#admin-merchants')
    page.locator('#tnav .more').click()
    page.locator('#snav').get_by_role('link', name='商戶', exact=True).click()
    panel.get_by_role('button', name='加商戶').click()
    panel.get_by_label('類型', exact=True).select_option('boat')
    panel.get_by_label('名稱').fill('後台測試船家')
    panel.get_by_label('地區').fill('屯門')
    panel.get_by_label('地址').fill('測試街 1 號')
    panel.get_by_label('營業時間').fill('預約')
    offer_text = panel.get_by_label('船家資料／店舖資料（會顯示喺詳情頁）')
    expect(offer_text).to_have_attribute('rows', '10')
    expect(offer_text).to_have_accessible_description('船家建議用 6 段格式：🚤 船隻、💰 收費、🕘 上落船時間、🗺️ 釣點、✅ 已包、🧳 自備')
    offer_text.fill(BOAT_INFO)
    panel.get_by_label('WhatsApp', exact=False).fill('+852 0000 0000')
    panel.get_by_label('標籤', exact=False).fill('包船，推薦商戶')
    panel.get_by_label('出發地點').fill('屯門碼頭')
    panel.get_by_label('釣魚方式', exact=False).fill('船釣、拖釣')
    facebook = panel.get_by_label('Facebook 網址')
    instagram = panel.get_by_label('Instagram 網址')
    price = panel.get_by_label('參考價（港幣，每位起價）')
    capacity = panel.get_by_label('載客量（人）')
    save = panel.get_by_role('button', name='儲存商戶')
    for field, bad, error, valid in (
        (facebook, 'http://example.com/boat', 'Facebook 網址', 'https://example.com/boat'),
        (instagram, 'https://', 'Instagram 網址', 'https://example.com/ig'),
        (price, '12.5', '每位起價', '1200'),
        (capacity, '0', '載客量', '8'),
        (capacity, '2147483648', '載客量', '8'),
    ):
        field.fill(bad)
        save.click()
        expect(panel.get_by_role('status')).to_contain_text(error)
        assert page.evaluate('adminMerchantRows.length') == 0
        field.fill(valid)
    panel.get_by_label('出發碼頭').fill('屯門公眾碼頭')
    panel.get_by_label('出海類型', exact=False).fill('即日艇釣, 夜釣，夜釣')
    expect(panel.get_by_label('主打', exact=False)).to_be_hidden()
    upload = panel.get_by_label('商戶授權相片', exact=False)
    upload.set_input_files(ROOT / 'assets/merchant-placeholder.webp')
    save.click()
    expect(panel.get_by_text('後台測試船家')).to_be_visible()
    row = page.evaluate('adminMerchantRows[0]')
    assert row['offer_text'] == BOAT_INFO
    assert row['type'] == 'boat' and row['departure'] == '屯門碼頭' and row['methods'] == ['船釣', '拖釣']
    assert row['whatsapp'] == '85200000000' and row['tags'] == ['包船'] and row['is_active'] is True
    assert row['facebook_url'] == 'https://example.com/boat' and row['instagram_url'] == 'https://example.com/ig'
    assert row['price_from'] == 1200 and row['capacity'] == 8 and row['departure_pier'] == '屯門公眾碼頭'
    assert row['trip_types'] == ['即日艇釣', '夜釣'] and row['specialties'] == []
    assert row['photo_url'].endswith(page.evaluate('adminMerchantUploads[0].path'))

    edit = panel.get_by_role('button', name='編輯')
    edit.click()
    expect(offer_text).to_have_value(BOAT_INFO)
    expect(price).to_have_value('1200')
    expect(panel.get_by_label('出海類型', exact=False)).to_have_value('即日艇釣,夜釣')
    expect(panel.get_by_text('資料最後更新：2026-11-16')).to_be_visible()
    active = panel.get_by_role('checkbox', name='啟用商戶')
    active.uncheck()
    upload.set_input_files(ROOT / 'assets/merchant-placeholder.webp')
    save.click()
    expect(panel.get_by_text('停用', exact=True)).to_be_visible()
    assert page.evaluate('adminMerchantRows[0].is_active') is False
    assert page.evaluate('adminMerchantDeletes[0] === adminMerchantUploads[0].path')

    edit.click()
    active.check()
    save.click()
    expect(panel.get_by_text('啟用', exact=True)).to_be_visible()
    assert page.evaluate('adminMerchantRows[0].is_active && adminMerchantUploads.length === 2')

    edit.click()
    expect(panel.get_by_role('heading', name='編輯商戶')).to_be_visible()
    page.evaluate("adminMerchantRows[0].updated_at = '2026-11-16T12:00:00Z'")
    upload.set_input_files(ROOT / 'assets/merchant-placeholder.webp')
    save.click()
    expect(panel.get_by_role('status')).to_have_text('商戶資料已更新，請重新載入商戶頁再編輯')
    assert page.evaluate('adminMerchantDeletes[1] === adminMerchantUploads[2].path')
    panel.get_by_role('button', name='返回商戶列表').click()
    panel.get_by_role('button', name='加商戶').click()
    panel.get_by_label('名稱').fill('後台測試漁具店')
    panel.get_by_label('地區').fill('西貢')
    panel.get_by_label('主打', exact=False).fill('磯釣、路亞，魚餌')
    expect(price).to_be_hidden()
    save.click()
    expect(panel.get_by_text('後台測試漁具店')).to_be_visible()
    shop = page.evaluate('adminMerchantRows[1]')
    assert shop['type'] == 'shop' and shop['specialties'] == ['磯釣', '路亞', '魚餌']
    assert shop['price_from'] is None and shop['capacity'] is None and shop['trip_types'] == []
    assert not errors, errors
    page.context.close()


if __name__ == '__main__':
    def run(browser, root, check):
        with ThreadingHTTPServer(('127.0.0.1', 0), partial(P2['QuietHandler'], directory=root)) as server:
            Thread(target=server.serve_forever, daemon=True).start()
            check(browser, f'http://127.0.0.1:{server.server_port}')

    with sync_playwright() as playwright, playwright.chromium.launch() as browser:
        run(browser, APP_ROOT, check_directory)
        run(browser, ROOT, check_admin)
        print('PASS merchant directory, v1 fallback, v2 details and admin validation, photos and activation')
