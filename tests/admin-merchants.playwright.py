"""Offline Playwright verification for admin merchants tab (prod & test) and production story editor."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
import json
import os
from pathlib import Path
from threading import Thread
from urllib.parse import urlsplit

from PIL import Image
from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
PROD_URL = 'https://lucizjohiycxdynrkjus.supabase.co'
TEST_REF = 'qyijyrcbzalvqiautvjf'
TEST_URL = f'https://{TEST_REF}.supabase.co'
SHOTS = os.getenv('ADMIN_PROD_SHOTS')

BOAT_INFO = (
    '🚤 船隻\n船隻：30呎雙引擎快艇\n\n船隻：最多 8 人\n\n'
    '💰 收費\n・每位 $1,200 起\n釣點：遠程另議\n其他船家資料\n・按季節調整\n\n'
    '🕘 上落船時間\n・早上 8 點出發，下晝 4 點回程\n\n'
    '🗺️ 釣點\n・西貢附近水域\n\n'
    '✅ 已包\n・救生衣同魚餌\n\n'
    '🧳 自備\n・釣竿同飲用水'
)

INITIAL_STORIES = [
    {
        'id': 'story-draft-1',
        'title': '被泥鯭「吉」的一天',
        'category': '出海經歷',
        'author_nickname': '阿明',
        'pull_quote': '小心背鰭硬棘！',
        'body': '今日去西貢磯釣，點知俾條泥鯭吉親隻手。',
        'cover_path': None,
        'photos': [],
        'species': '泥鯭',
        'weight_kg': 0.3,
        'public_area': '西貢',
        'method': '手絲',
        'qa': [],
        'is_featured': False,
        'is_published': False,
        'ai_image_notice': None,
        'issue_no': None,
        'created_at': '2026-12-05T10:00:00Z',
        'published_at': None,
    },
    {
        'id': 'story-pub-1',
        'title': '維港夜釣大尾魷',
        'category': '難忘魚獲',
        'author_nickname': '阿海',
        'pull_quote': '',
        'body': '夜晚水清，連中三隻大尾魷。',
        'cover_path': 'existing-cover.jpg',
        'photos': [],
        'species': '大尾魷',
        'weight_kg': 1.2,
        'public_area': '九龍城',
        'method': '木蝦',
        'qa': [],
        'is_featured': True,
        'is_published': True,
        'ai_image_notice': None,
        'issue_no': 1,
        'created_at': '2026-12-01T10:00:00Z',
        'published_at': '2026-12-01T12:00:00Z',
    },
]


def make_mock_sdk(seed_stories=None):
    stories_json = json.dumps(seed_stories or [], ensure_ascii=False)
    return f"""
window.calls = [];
window.adminMerchantRows = [];
window.adminMerchantUploads = [];
window.adminMerchantDeletes = [];
window.storyUploads = [];
window.storySigned = [];
window.stories = {stories_json};
window.supabase = {{
  createClient: (url, key, options) => {{
    window.connection = {{url, key, auth: {{storageKey: options?.auth?.storageKey}}}};
    return {{
      auth: {{
        getSession: async () => ({{data: {{session: {{user: {{id: 'admin-fixture', email: 'admin@fishing.test'}}}}}}}}),
        onAuthStateChange: () => ({{data: {{subscription: {{unsubscribe() {{}}}}}}}}),
        signOut: async () => ({{}}),
      }},
      rpc: async (name, args) => {{
        calls.push([name, args]);
        if (name === 'is_admin') return {{data: true}};
        if (name === 'admin_badges') return {{data: {{pending_reviews: 0, new_feedback: 0}}}};
        if (name === 'community_admin_story_list') return {{data: structuredClone(window.stories)}};
        if (name === 'community_admin_story_save') {{
          const id = args.p_id || ('story-' + (window.stories.length + 1));
          const idx = window.stories.findIndex(s => s.id === id);
          const next = {{
            ...(idx >= 0 ? window.stories[idx] : {{created_at: '2026-12-06T09:00:00Z', issue_no: null, published_at: null}}),
            ...args.p_story,
            id,
            published_at: args.p_story.is_published ? '2026-12-06T09:05:00Z' : null,
          }};
          if (idx >= 0) window.stories[idx] = next;
          else window.stories.unshift(next);
          return {{data: id}};
        }}
        if (name === 'community_admin_unpublish') {{
          const s = window.stories.find(item => item.id === args.p_id);
          if (s) s.is_published = false;
          return {{data: null}};
        }}
        return {{data: {{}}}};
      }},
      from(table) {{
        if (table !== 'merchants') throw Error('Unexpected table ' + table);
        let edit = false, payload = null;
        const filters = {{}};
        const query = {{
          select: fields => {{ window.adminMerchantFields = fields; return query; }},
          order: () => query,
          range: async (start, end) => {{
            if (window.adminSchemaV1 && adminMerchantFields.includes('facebook_url')) {{
              return {{error: {{code: 'PGRST204'}}}};
            }}
            return {{data: structuredClone(adminMerchantRows.slice(start, end + 1))}};
          }},
          eq: (field, value) => {{ filters[field] = value; return query; }},
          insert: data => {{ payload = data; return query; }},
          update: data => {{ edit = true; payload = data; return query; }},
          async single() {{
            if (!edit) {{
              if (adminMerchantRows.some(row => row.id === payload.id)) {{
                return {{error: {{code: '23505'}}, status: 409}};
              }}
              adminMerchantRows.push({{updated_at: '2026-11-15T20:00:00Z', ...payload}});
              return {{data: {{id: payload.id}}, status: 201}};
            }}
            const row = adminMerchantRows.find(r => Object.entries(filters).every(([k, v]) => r[k] === v));
            if (!row) return {{error: {{code: 'PGRST116'}}, status: 406}};
            Object.assign(row, payload, {{updated_at: new Date(Date.parse(row.updated_at) + 1000).toISOString()}});
            return {{data: {{id: row.id}}, status: 200}};
          }},
        }};
        return query;
      }},
      storage: {{
        from: bucket => ({{
          upload: async (path, file, options) => {{
            if (bucket === 'merchant-photos') {{
              adminMerchantUploads.push({{bucket, path, type: options.contentType, size: file.size}});
              return {{data: {{path}}}};
            }}
            const image = await createImageBitmap(file);
            const data = new Uint8Array(await file.arrayBuffer());
            storyUploads.push({{
              bucket,
              path,
              type: file.type,
              w: image.width,
              h: image.height,
              exif: new TextDecoder().decode(data).includes('Exif'),
            }});
            image.close();
            return {{data: {{path}}}};
          }},
          getPublicUrl: path => ({{
            data: {{publicUrl: url + '/storage/v1/object/public/' + bucket + '/' + path}},
          }}),
          remove: async paths => {{
            adminMerchantDeletes.push(...paths);
            return {{data: paths}};
          }},
          createSignedUrls: async paths => {{
            storySigned.push(paths);
            return {{
              data: paths.map(path => ({{
                path,
                signedUrl: url + '/storage/v1/object/sign/' + bucket + '/' + path,
              }})),
            }};
          }},
        }}),
      }},
    }};
  }},
}};
"""


def make_webp_bytes():
    stream = BytesIO()
    Image.new('RGB', (480, 320), '#0b6e79').save(stream, 'WEBP')
    return stream.getvalue()


def make_jpeg_with_exif():
    stream = BytesIO()
    im = Image.new('RGB', (2400, 1200), '#366885')
    exif = Image.Exif()
    exif[270] = 'fixture metadata'
    im.save(stream, 'JPEG', exif=exif)
    return {'name': 'source.jpg', 'mimeType': 'image/jpeg', 'buffer': stream.getvalue()}


class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass


def attach_offline_routes(page, origin, sdk_body, webp_bytes, remote_db):
    def route(r):
        url = r.request.url
        if '@supabase/supabase-js' in url:
            return r.fulfill(content_type='application/javascript', body=sdk_body)
        if '/storage/v1/object/public/merchant-photos/' in url:
            return r.fulfill(content_type='image/webp', body=webp_bytes)
        if '/storage/v1/object/sign/community-story-covers/' in url:
            return r.fulfill(path=ROOT / 'icon-192.png', content_type='image/png')
        if url.startswith(origin + '/'):
            return r.continue_()
        if (urlsplit(url).hostname or '').endswith('.supabase.co'):
            remote_db.append(url)
        return r.abort()

    page.route('**/*', route)


def stitch_side_by_side(left_bytes, right_bytes, out_path):
    left = Image.open(BytesIO(left_bytes))
    right = Image.open(BytesIO(right_bytes))
    gap = 12
    canvas = Image.new('RGB', (left.width + gap + right.width, max(left.height, right.height)), '#dfe7e8')
    canvas.paste(left, (0, 0))
    canvas.paste(right, (left.width + gap, 0))
    canvas.save(out_path)


def check_merchants_prod(browser, origin, webp_bytes):
    page = browser.new_page(viewport={'width': 390, 'height': 844}, service_workers='block')
    errors, remote_db = [], []
    page.on('pageerror', lambda e: errors.append(str(e)))
    attach_offline_routes(page, origin, make_mock_sdk(), webp_bytes, remote_db)

    page.goto(origin + '/admin.html#merchants')
    expect(page.locator('#test-banner')).to_have_count(0)
    assert page.evaluate('Object.keys(window.merchantsLib)') == ['renderAdmin']
    connection = page.evaluate('connection')
    assert connection['url'] == PROD_URL
    assert connection['auth']['storageKey'] is None

    # Verify 「商戶」 and 「釣友故事」 appear under 「管理」 in side nav, with distinct store icon.
    page.locator('#tnav .more').click()
    snav = page.locator('#snav')
    expect(snav.get_by_role('link', name='商戶', exact=True)).to_be_visible()
    expect(snav.get_by_role('link', name='釣友故事', exact=True)).to_be_visible()
    assert snav.locator('.ng:text-is("內容與用戶") ~ a[data-tab="merchants"]').count() == 1
    assert snav.locator('a[data-tab="merchants"] use').get_attribute('href') == '#i-store'
    assert snav.locator('a[data-tab="catches"] use').get_attribute('href') == '#i-fish'
    page.locator('#side .x-close').click()

    panel = page.locator('#admin-merchants')
    expect(panel.get_by_text('未有商戶')).to_be_visible()

    # Add boat merchant with v2 fields and validation checks.
    panel.get_by_role('button', name='加商戶').click()
    expect(panel.get_by_role('heading', name='船家資料')).to_be_visible()
    panel.get_by_role('button', name='儲存商戶').click()
    expect(panel.get_by_role('status')).to_have_text('請填寫商戶名稱同地區')
    panel.get_by_label('名稱').fill('示範海風號')
    panel.get_by_label('地區').fill('屯門')
    panel.get_by_label('地址').fill('屯門公眾碼頭 2 號泊位')
    panel.get_by_label('營業時間').fill('每日 07:00–18:00（預約）')
    boat_fields = {
        '船隻': '・最多 8 人',
        '收費': '・每位 $1,200 起',
        '上落船地點': '屯門公眾碼頭',
        '釣點': '西貢外海',
    }
    hint = '只填大概海域，唔好填準確位置'
    expect(panel.get_by_label('釣點（必填）')).to_have_attribute('placeholder', hint)
    expect(panel.get_by_text(hint, exact=True)).to_be_visible()
    heading = panel.get_by_role('heading', name='船家資料')
    for scheme in ('light', 'dark'):
        page.emulate_media(color_scheme=scheme)
        expect(heading).to_have_css('color', 'rgb(255, 255, 255)')
        expect(heading).to_have_css('font-size', '18px')
        for label in boat_fields:
            expect(panel.get_by_text(label + '（必填）', exact=True)).to_have_css('color', 'rgb(245, 185, 74)')
    page.emulate_media(color_scheme='light')
    panel.get_by_label('WhatsApp', exact=False).fill('+852 0000 0000')
    panel.get_by_label('標籤', exact=False).fill('包船，推薦商戶')
    panel.get_by_label('出發地點').fill('屯門碼頭')
    panel.get_by_label('釣魚方式', exact=False).fill('船釣、拖釣')

    facebook = panel.get_by_label('Facebook 網址')
    instagram = panel.get_by_label('Instagram 網址')
    price = panel.get_by_label('參考價（港幣，每位起價）')
    capacity = panel.get_by_label('載客量（人）')
    save = panel.get_by_role('button', name='儲存商戶')

    save.click()
    expect(panel.get_by_role('status')).to_have_text('請填寫船家必填資料：船隻、收費、上落船地點、釣點')
    assert page.evaluate('adminMerchantRows.length') == 0
    for label, value in boat_fields.items():
        control = panel.get_by_label(label + '（必填）')
        expect(control).to_have_attribute('required', '')
        control.fill(value)
    for label, value in boat_fields.items():
        control = panel.get_by_label(label + '（必填）')
        control.fill('   ')
        save.click()
        expect(panel.get_by_role('status')).to_have_text('請填寫船家必填資料：' + label)
        assert page.evaluate('adminMerchantRows.length') == 0
        control.fill(value)

    for field, bad, err_text, valid in (
        (facebook, 'http://example.com/boat', 'Facebook 網址', 'https://facebook.com/haifengboat'),
        (instagram, 'https://', 'Instagram 網址', 'https://instagram.com/haifengboat'),
        (price, '12.5', '每位起價', '1200'),
        (capacity, '0', '載客量', '8'),
        (capacity, '2147483648', '載客量', '8'),
    ):
        field.fill(bad)
        save.click()
        expect(panel.get_by_role('status')).to_contain_text(err_text)
        assert page.evaluate('adminMerchantRows.length') == 0
        field.fill(valid)

    panel.get_by_label('出發碼頭').fill('屯門公眾碼頭')
    panel.get_by_label('出海類型', exact=False).fill('即日艇釣, 夜釣，夜釣')
    expect(panel.get_by_label('主打', exact=False)).to_have_count(0)
    upload = panel.get_by_label('商戶授權相片', exact=False)
    upload.set_input_files({'name': 'boat.webp', 'mimeType': 'image/webp', 'buffer': webp_bytes})
    assert page.evaluate('document.documentElement.scrollWidth === innerWidth')
    save.click()

    expect(panel.get_by_text('示範海風號')).to_be_visible()
    row = page.evaluate('adminMerchantRows[0]')
    assert row['type'] == 'boat' and row['whatsapp'] == '85200000000'
    assert row['tags'] == ['包船'] and row['is_active'] is True
    assert row['price_from'] == 1200 and row['capacity'] == 8 and row['departure_pier'] == '屯門公眾碼頭'
    assert row['trip_types'] == ['即日艇釣', '夜釣'] and row['specialties'] == []
    assert row['photo_url'].startswith(PROD_URL + '/storage/v1/object/public/merchant-photos/')
    assert page.evaluate('adminMerchantUploads[0].bucket') == 'merchant-photos'

    assert row['offer_text'] == (
        '🚤 船隻\n・最多 8 人\n\n💰 收費\n・每位 $1,200 起\n\n'
        '📍 上落船地點\n屯門公眾碼頭\n\n🗺️ 釣點\n西貢外海'
    )

    # Open the shop section and verify its list and form are independent.
    shop_section = panel.get_by_role('button', name='店舖資料', exact=True)
    boat_section = panel.get_by_role('button', name='船家資料', exact=True)
    shop_section.click()
    expect(shop_section).to_have_attribute('aria-pressed', 'true')
    expect(panel.get_by_text('示範海風號')).to_have_count(0)
    panel.get_by_role('button', name='加商戶').click()
    panel.get_by_label('名稱').fill('示範港灣釣具')
    panel.get_by_label('地區').fill('西貢')
    panel.get_by_label('主打', exact=False).fill('磯釣、路亞，魚餌')
    expect(panel.get_by_label('參考價（港幣，每位起價）')).to_have_count(0)
    for label in boat_fields:
        expect(panel.get_by_label(label + '（必填）')).to_have_count(0)
    panel.get_by_label('店舖資料（會顯示喺詳情頁）').fill('示範店舖介紹')
    save.click()
    expect(panel.get_by_text('示範港灣釣具')).to_be_visible()
    shop = page.evaluate('adminMerchantRows[1]')
    assert shop['type'] == 'shop' and shop['specialties'] == ['磯釣', '路亞', '魚餌']
    assert page.evaluate('document.documentElement.scrollWidth === innerWidth')
    assert panel.locator('[data-mer-add]').bounding_box()['height'] >= 44
    for edit_btn in panel.locator('[data-mer-edit]').all():
        assert edit_btn.bounding_box()['height'] >= 44

    assert shop['offer_text'] == '示範店舖介紹'
    boat_section.click()
    expect(panel.get_by_text('示範港灣釣具')).to_have_count(0)
    expect(panel.get_by_text('示範海風號')).to_be_visible()

    list_shot = None
    if SHOTS:
        page.evaluate("scrollTo({top:0, behavior:'instant'})")
        list_shot = page.screenshot(animations='disabled', scale='css')

    # Load the previous six-section format and retain an unstructured preamble.
    legacy_notes = '示範舊資料：船上有遮蔭。'
    legacy_offer = (
        BOAT_INFO.replace('🚤 船隻', '🚤船隻')
        .replace('\n\n💰', '\n💰')
        .replace('\n釣點：', '\n\n釣點：')
        .replace('\n其他船家資料', '\n\n其他船家資料')
        .replace('\n\n🕘 上落船時間\n', '\n🕘 上落船時間：')
        .replace('🗺️ 釣點', '🗺　 釣點')
    )
    page.evaluate('(text) => adminMerchantRows[0].offer_text = text', legacy_notes + '\n' + legacy_offer)
    # Reload the merchant panel so the list uses the legacy fixture from storage.
    page.locator('#tnav .more').click()
    page.locator('#snav').get_by_role('link', name='商戶', exact=True).click()
    panel.get_by_role('button', name='編輯').first.click()
    expect(panel.get_by_role('heading', name='編輯商戶')).to_be_visible()
    expect(panel.get_by_role('img', name='現有相片')).to_be_visible()
    expect(panel.get_by_label('出海類型', exact=False)).to_have_value('即日艇釣、夜釣')
    assert panel.locator('[data-mer-cancel]').bounding_box()['height'] >= 44
    assert save.bounding_box()['height'] >= 44
    assert page.evaluate('document.documentElement.scrollWidth === innerWidth')

    if SHOTS and list_shot is not None:
        page.evaluate("scrollTo({top:0, behavior:'instant'})")
        full_h = page.evaluate('Math.max(844, document.documentElement.scrollHeight)')
        page.set_viewport_size({'width': 390, 'height': full_h})
        edit_shot = page.screenshot(animations='disabled', scale='css')
        page.set_viewport_size({'width': 390, 'height': 844})
        stitch_side_by_side(list_shot, edit_shot, Path(SHOTS) / 'admin-prod-merchants.png')

    expected_bodies = {
        '船隻（必填）': '船隻：30呎雙引擎快艇\n\n船隻：最多 8 人',
        '收費（必填）': '・每位 $1,200 起\n\n釣點：遠程另議\n\n其他船家資料\n・按季節調整',
        '上落船時間': '・早上 8 點出發，下晝 4 點回程',
        '釣點（必填）': '・西貢附近水域',
        '已包': '・救生衣同魚餌',
        '自備': '・釣竿同飲用水',
    }
    for label, body in expected_bodies.items():
        expect(panel.get_by_label(label, exact=True)).to_have_value(body)
    expect(panel.get_by_label('其他現有船家資料')).to_have_value(legacy_notes)
    expect(panel.get_by_label('上落船地點（必填）')).to_have_value('')
    save.click()
    expect(panel.get_by_role('status')).to_have_text('請填寫船家必填資料：上落船地點')
    panel.get_by_label('上落船地點（必填）').fill('屯門公眾碼頭')
    panel.get_by_label('出海類型', exact=False).fill('即日艇釣、夜釣, 深海')
    active = panel.get_by_role('checkbox', name='啟用商戶')
    active.uncheck()
    upload.set_input_files({'name': 'boat2.webp', 'mimeType': 'image/webp', 'buffer': webp_bytes})
    save.click()
    expect(panel.get_by_text('停用', exact=True)).to_be_visible()
    assert page.evaluate('adminMerchantRows[0].is_active') is False
    assert page.evaluate('adminMerchantRows[0].trip_types') == ['即日艇釣', '夜釣', '深海']
    assert page.evaluate('adminMerchantDeletes[0] === adminMerchantUploads[0].path')

    updated_offer = page.evaluate('adminMerchantRows[0].offer_text')
    assert '📍 上落船地點\n屯門公眾碼頭' in updated_offer
    assert legacy_notes in updated_offer

    # Optimistic concurrency conflict deletes the orphan upload.
    panel.get_by_role('button', name='編輯').first.click()
    for label, body in expected_bodies.items():
        expect(panel.get_by_label(label, exact=True)).to_have_value(body)
    expect(panel.get_by_label('上落船地點（必填）')).to_have_value('屯門公眾碼頭')
    expect(panel.get_by_label('其他現有船家資料')).to_have_value(legacy_notes)
    page.evaluate("adminMerchantRows[0].updated_at = '2026-11-16T12:00:00Z'")
    upload.set_input_files({'name': 'boat3.webp', 'mimeType': 'image/webp', 'buffer': webp_bytes})
    save.click()
    expect(panel.get_by_role('status')).to_have_text('商戶資料已更新，請重新載入商戶頁再編輯')
    assert page.evaluate('adminMerchantDeletes[1] === adminMerchantUploads[2].path')

    # Edit shop merchant: verify specialties prefill with '、' and mixed-separator save.
    panel.get_by_role('button', name='返回商戶列表').click()
    shop_section.click()
    panel.get_by_role('button', name='編輯').click()
    expect(panel.get_by_label('店舖資料（會顯示喺詳情頁）')).to_have_value('示範店舖介紹')
    expect(panel.get_by_label('主打', exact=False)).to_have_value('磯釣、路亞、魚餌')
    panel.get_by_label('主打', exact=False).fill('磯釣、路亞,手絲')
    save.click()
    expect(panel.get_by_text('示範港灣釣具')).to_be_visible()
    assert page.evaluate("adminMerchantRows.find(r => r.name === '示範港灣釣具').specialties") == ['磯釣', '路亞', '手絲']

    # v1 schema fallback.
    page.evaluate('window.adminSchemaV1 = true')
    page.locator('#tnav .more').click()
    page.locator('#snav').get_by_role('link', name='商戶', exact=True).click()
    expect(panel.get_by_text('示範海風號')).to_be_visible()
    assert 'facebook_url' not in page.evaluate('adminMerchantFields')
    shop_section.click()
    panel.get_by_role('button', name='加商戶').click()
    expect(panel.get_by_label('Facebook 網址')).to_have_count(0)
    panel.get_by_label('名稱').fill('示範 v1 漁具店')
    panel.get_by_label('地區').fill('大埔')
    save.click()
    expect(panel.get_by_text('示範 v1 漁具店')).to_be_visible()

    assert not errors and not remote_db, (errors, remote_db)
    page.context.close()


def check_merchants_test(browser, origin, webp_bytes):
    page = browser.new_page(viewport={'width': 390, 'height': 844}, service_workers='block')
    errors, remote_db = [], []
    page.on('pageerror', lambda e: errors.append(str(e)))
    attach_offline_routes(page, origin, make_mock_sdk(), webp_bytes, remote_db)

    page.goto(origin + '/admin.html?env=test#merchants')
    expect(page.get_by_text('測試模式：連接測試資料庫', exact=True)).to_be_visible()
    connection = page.evaluate('connection')
    assert connection['url'] == TEST_URL
    assert TEST_REF in connection['auth']['storageKey']

    panel = page.locator('#admin-merchants')
    panel.get_by_role('button', name='店舖資料', exact=True).click()
    panel.get_by_role('button', name='加商戶').click()
    panel.get_by_label('名稱').fill('示範測試商戶')
    panel.get_by_label('地區').fill('香港島')
    panel.get_by_label('商戶授權相片', exact=False).set_input_files(
        {'name': 'test.webp', 'mimeType': 'image/webp', 'buffer': webp_bytes}
    )
    panel.get_by_role('button', name='儲存商戶').click()
    expect(panel.get_by_text('示範測試商戶')).to_be_visible()
    row = page.evaluate('adminMerchantRows[0]')
    assert row['photo_url'].startswith(TEST_URL + '/storage/v1/object/public/merchant-photos/')
    assert page.evaluate('adminMerchantUploads[0].bucket') == 'merchant-photos'
    assert not errors and not remote_db, (errors, remote_db)
    page.context.close()


def check_stories_prod(browser, origin, webp_bytes):
    page = browser.new_page(viewport={'width': 390, 'height': 844}, service_workers='block')
    errors, remote_db = [], []
    page.on('pageerror', lambda e: errors.append(str(e)))
    attach_offline_routes(page, origin, make_mock_sdk(INITIAL_STORIES), webp_bytes, remote_db)

    page.goto(origin + '/admin.html#stories')
    expect(page.locator('#test-banner')).to_have_count(0)
    connection = page.evaluate('connection')
    assert connection['url'] == PROD_URL
    assert connection['auth']['storageKey'] is None

    main = page.locator('main')
    expect(main.get_by_role('heading', name='釣友故事')).to_be_visible()
    draft_row = main.locator('.story-list-row', has_text='被泥鯭「吉」的一天')
    expect(draft_row).to_be_visible()
    expect(draft_row).to_contain_text('草稿')
    pub_row = main.locator('.story-list-row', has_text='維港夜釣大尾魷')
    expect(pub_row).to_be_visible()
    expect(pub_row).to_contain_text('已發佈')
    assert main.get_by_role('button', name='新增故事').bounding_box()['height'] >= 44
    for btn in main.locator('.story-list-row .btn').all():
        assert btn.bounding_box()['height'] >= 44

    # Edit the unpublished production story.
    draft_row.get_by_role('button', name='編輯').click()
    form = main.locator('form')
    expect(form.get_by_role('heading', name='編輯故事')).to_be_visible()
    expect(form.get_by_label('標題', exact=True)).to_have_value('被泥鯭「吉」的一天')
    for btn in form.locator('.btn').all():
        assert btn.bounding_box()['height'] >= 44
    assert form.evaluate('el => el.scrollWidth <= el.clientWidth && document.documentElement.scrollWidth === innerWidth')

    if SHOTS:
        page.evaluate("scrollTo({top:0, behavior:'instant'})")
        page.screenshot(path=Path(SHOTS) / 'admin-prod-story.png', animations='disabled', scale='css')

    # Upload cover + 2 inline photos, set AI notice, and publish on production DB.
    jpg = make_jpeg_with_exif()
    form.get_by_label('封面相片').set_input_files(jpg)
    form.get_by_role('button', name='新增相片').click()
    form.get_by_role('button', name='新增相片').click()
    photo_inputs = form.locator('input[name="photo"]')
    photo_inputs.nth(0).set_input_files(jpg)
    photo_inputs.nth(1).set_input_files(jpg)
    captions = form.locator('input[name="caption"]')
    captions.nth(0).fill('吉親隻手')
    captions.nth(1).fill('泥鯭真身')
    form.get_by_role('button', name='插入 [相1]').click()
    form.get_by_role('button', name='插入 [相2]').click()
    form.get_by_label('作者提供照片不足，部分以AI圖片還原場景').check()
    form.get_by_label('已取得作者同意使用文字同相片').check()
    form.get_by_role('button', name='發佈故事').click()

    expect(draft_row).to_contain_text('已發佈')
    uploads = page.evaluate('storyUploads')
    assert len(uploads) == 3
    for u in uploads:
        assert (u['bucket'], u['type'], u['w'], u['h'], u['exif']) == (
            'community-story-covers', 'image/jpeg', 1600, 800, False
        )
    saved = page.evaluate("calls.filter(([n]) => n === 'community_admin_story_save').at(-1)[1]")
    assert saved['p_id'] == 'story-draft-1'
    assert saved['p_story']['is_published'] is True
    assert saved['p_story']['ai_image_notice'] == 'partial'
    assert len(saved['p_story']['photos']) == 2

    # Re-open edited story and confirm signed preview URLs come from production storage.
    draft_row.get_by_role('button', name='編輯').click()
    expect(form.get_by_role('img', name='目前相片')).to_have_count(3)
    for img in form.get_by_role('img', name='目前相片').all():
        assert (img.get_attribute('src') or '').startswith(PROD_URL + '/storage/v1/object/sign/community-story-covers/')

    # Unpublish back to draft.
    draft_row.get_by_role('button', name='下架').click()
    page.get_by_role('dialog').get_by_role('button', name='下架').click()
    expect(draft_row).to_contain_text('草稿')

    # Create a brand-new draft in production mode.
    main.get_by_role('button', name='新增故事').click()
    form.get_by_label('標題', exact=True).fill('大美督早晨')
    form.get_by_label('作者暱稱', exact=True).fill('阿強')
    form.get_by_label('內文', exact=True).fill('朝早潮漲開釣')
    form.get_by_role('button', name='儲存草稿').click()
    expect(main.locator('.story-list-row', has_text='大美督早晨')).to_contain_text('草稿')

    assert not errors and not remote_db, (errors, remote_db)
    page.context.close()


if __name__ == '__main__':
    webp_bytes = make_webp_bytes()
    with ThreadingHTTPServer(('127.0.0.1', 0), partial(QuietHandler, directory=ROOT)) as server, sync_playwright() as pw:
        Thread(target=server.serve_forever, daemon=True).start()
        origin = f'http://127.0.0.1:{server.server_port}'
        browser = pw.chromium.launch()
        check_merchants_prod(browser, origin, webp_bytes)
        check_merchants_test(browser, origin, webp_bytes)
        check_stories_prod(browser, origin, webp_bytes)
        browser.close()
    print('PASS admin merchants (prod & test) and production story editor')
