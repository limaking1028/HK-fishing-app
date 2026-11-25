"""後台排行榜宣傳離線驗收。"""
from functools import partial
import base64
import os
import re
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
SCREENSHOTS = os.environ.get('ADMIN_LBPROMO_SCREENSHOTS')
SDK = """
window.promoWrites = [];
window.prizeUploads = [];
let prizeImageUrl = null;
window.supabase = {createClient: projectUrl => ({
  storage:{from: bucket => ({
    upload: async (path, blob, options) => {
      const bitmap = await createImageBitmap(blob);
      prizeUploads.push({bucket, path, type:blob.type, width:bitmap.width, height:bitmap.height, options});
      bitmap.close();
      return window.failPrizeUpload ? {error:{statusCode:403}} : {data:{path}};
    },
    getPublicUrl: path => ({data:{publicUrl:projectUrl + '/storage/v1/object/public/' + bucket + '/' + path}})
  })},
  auth:{getSession:async () => ({data:{session:{user:{id:'admin-fixture'}}}})},
  rpc:async (name,args) => {
    if (name === 'is_admin') return {data: !location.search.includes('guest')};
    if (name === 'admin_get_leaderboard_sponsor') return {data:{
      shop_name:'維港釣具', prize_image_url:prizeImageUrl, starts_at:'2020-01-01T10:00:00Z', ends_at:'2099-01-01T10:00:00Z'
    }};
    if (name === 'admin_get_leaderboard_contest') return {data:{visible:true,title:'釣魚比賽預告'}};
    if (name.startsWith('admin_set_leaderboard_')) {
      promoWrites.push([name,args]);
      if (name === 'admin_set_leaderboard_sponsor') {
        if (window.rejectPrizeUrl) return {error:{message:'invalid_image_url'}};
        prizeImageUrl = args.p_prize_image_url;
      }
      if (args.p_title === '儲存失敗測試') return {error:{message:'forbidden'}};
    }
    return {data:{}};
  }
})};
"""


class Handler(SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass


with ThreadingHTTPServer(('127.0.0.1', 0), partial(Handler, directory=ROOT)) as server, sync_playwright() as p:
    Thread(target=server.serve_forever, daemon=True).start()
    origin = f'http://127.0.0.1:{server.server_port}'
    browser = p.chromium.launch()
    page = browser.new_page(viewport={'width':390,'height':844}, service_workers='block', timezone_id='America/New_York')

    def offline(route):
        if route.request.url.startswith(origin + '/'):
            return route.continue_()
        if '@supabase/supabase-js' in route.request.url:
            return route.fulfill(content_type='application/javascript', body=SDK)
        if re.search(r'/storage/v1/object/public/leaderboard-sponsor/prize-\d+\.jpg$', route.request.url):
            return route.fulfill(path=ROOT / 'photos/黑鱲.webp', content_type='image/webp')
        return route.abort()

    page.route('**/*', offline)
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    submenu = page.locator('#snav')
    promo_link = submenu.get_by_role('link', name='排行榜宣傳', exact=True)
    promo_heading = page.locator('main').get_by_role('heading', name='排行榜宣傳', exact=True)
    growth_links = submenu.locator('.ng:text-is("增長") + a + a')

    for width, height in [(1280, 900), (375, 812)]:
        page.set_viewport_size({'width': width, 'height': height})
        page.goto(origin + '/admin.html#overview')
        expect(page.locator('main').get_by_role('heading', name='總覽', exact=True)).to_be_visible()
        if width == 375:
            page.locator('#tnav').get_by_role('button', name='更多').click()
        expect(promo_link).to_be_visible()
        expect(growth_links).to_have_text('排行榜宣傳')
        if SCREENSHOTS:
            screenshot_dir = Path(SCREENSHOTS)
            screenshot_dir.mkdir(parents=True, exist_ok=True)
            page.screenshot(path=screenshot_dir / f'admin-lbpromo-menu-{width}.png', animations='disabled')
        promo_link.click()
        expect(page).to_have_url(re.compile(r'#lbpromo$'))
        expect(promo_heading).to_be_visible()

    expect(page.locator('main')).to_contain_text('排行榜宣傳')
    expect(page.locator('main')).to_contain_text('贊助生效中')
    expect(page.locator('#lb-sponsor_start')).to_have_value('2020-01-01T18:00')

    page.locator('#lb-link_url').fill('http://example.org/shop')
    page.get_by_role('button', name='儲存贊助').click()
    expect(page.locator('#toast')).to_have_text('連結只接受 HTTPS 網址')
    page.locator('#lb-link_url').fill('https://example.org/shop')
    page.get_by_role('button', name='儲存贊助').click()
    page.locator('#dno').click()
    assert page.evaluate('promoWrites.length') == 0
    page.get_by_role('button', name='儲存贊助').click()
    page.locator('#dyes').click()
    expect(page.locator('#toast')).to_have_text('已儲存贊助')
    assert page.evaluate('promoWrites[0][1].p_starts_at') == '2020-01-01T18:00:00+08:00'

    file_input = page.get_by_label('獎品相片', exact=True)
    prize_preview = page.get_by_alt_text('獎品相片預覽')
    remove = page.get_by_role('button', name='移除相片')
    save = page.get_by_role('button', name='儲存贊助')
    data_url = page.evaluate("""() => {
      const canvas = document.createElement('canvas');
      canvas.width = 2400;
      canvas.height = 1600;
      return canvas.toDataURL('image/png');
    }""")
    picture = {'name':'prize.png', 'mimeType':'image/png',
               'buffer':base64.b64decode(data_url.split(',')[1])}
    file_input.set_input_files(picture)
    expect(prize_preview).to_be_visible()
    expect(prize_preview).to_have_attribute('src', re.compile(r'^blob:'))
    page.evaluate('window.failPrizeUpload = true')
    save.click()
    page.locator('#dyes').click()
    expect(page.locator('#toast')).to_have_text('上載失敗：你冇權限上載獎品相片')
    assert page.evaluate('promoWrites.length') == 1

    page.evaluate('window.failPrizeUpload = false')
    save.click()
    page.locator('#dyes').click()
    expect(page.locator('#toast')).to_have_text('已儲存贊助')
    expect(prize_preview).to_have_attribute('src', re.compile(r'/leaderboard-sponsor/prize-\d+\.jpg$'))
    uploaded = page.evaluate('prizeUploads.at(-1)')
    assert (uploaded['bucket'], uploaded['type'], uploaded['width'], uploaded['height']) == (
        'leaderboard-sponsor', 'image/jpeg', 1200, 800)
    assert uploaded['options'] == {'contentType':'image/jpeg', 'upsert':False}
    assert page.evaluate('promoWrites.at(-1)[1].p_prize_image_url') == prize_preview.get_attribute('src')

    page.evaluate('window.rejectPrizeUrl = true')
    save.click()
    page.locator('#dyes').click()
    expect(page.locator('#toast')).to_have_text('相片網址唔正確，請重新上載')
    page.evaluate('window.rejectPrizeUrl = false')
    remove.click()
    expect(prize_preview).to_be_hidden()
    save.click()
    page.locator('#dyes').click()
    expect(page.locator('#toast')).to_have_text('已儲存贊助')
    assert page.evaluate('promoWrites.at(-1)[1].p_prize_image_url') is None
    expect(prize_preview).to_be_hidden()

    expect(page.locator('#lb-contest-preview')).to_contain_text('即將開始，敬請期待')
    page.locator('#lb-contest_start').fill('2030-01-02T18:30')
    expect(page.locator('#lb-contest-preview')).to_contain_text('2030-01-02 18:30（香港時間）')
    page.get_by_role('checkbox', name='顯示比賽預告').uncheck()
    page.get_by_role('button', name='儲存比賽預告').click()
    page.locator('#dyes').click()
    expect(page.locator('#toast')).to_have_text('已儲存比賽預告')
    assert page.evaluate('promoWrites.at(-1)[1]') == {
        'p_visible':False, 'p_title':'釣魚比賽預告', 'p_subtitle':'', 'p_starts_at':'2030-01-02T18:30:00+08:00'
    }

    page.locator('#lb-title').fill('儲存失敗測試')
    page.get_by_role('button', name='儲存比賽預告').click()
    page.locator('#dyes').click()
    expect(page.locator('#toast')).to_have_text('你冇權限改排行榜宣傳')
    page.goto(origin + '/admin.html?guest#lbpromo')
    expect(page.get_by_role('heading', name='冇權限')).to_be_visible()
    expect(page.locator('#lb-shop_name')).to_have_count(0)
    assert not errors, errors
    browser.close()
print('PASS 後台桌面及手機導航、獎品相片上載、壓縮、預覽、移除、錯誤提示同比賽設定')
