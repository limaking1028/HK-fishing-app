"""後台排行榜宣傳離線驗收。"""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
SDK = """
window.promoWrites = [];
window.supabase = {createClient: () => ({
  auth:{getSession:async () => ({data:{session:{user:{id:'admin-fixture'}}}})},
  rpc:async (name,args) => {
    if (name === 'is_admin') return {data: !location.search.includes('guest')};
    if (name === 'admin_get_leaderboard_sponsor') return {data:{
      shop_name:'維港釣具', starts_at:'2020-01-01T10:00:00Z', ends_at:'2099-01-01T10:00:00Z'
    }};
    if (name === 'admin_get_leaderboard_contest') return {data:{visible:true,title:'釣魚比賽預告'}};
    if (name.startsWith('admin_set_leaderboard_')) {
      promoWrites.push([name,args]);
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
        return route.abort()

    page.route('**/*', offline)
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.goto(origin + '/admin.html#lbpromo')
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

    expect(page.locator('#lb-contest-preview')).to_contain_text('即將開始，敬請期待')
    page.locator('#lb-contest_start').fill('2030-01-02T18:30')
    expect(page.locator('#lb-contest-preview')).to_contain_text('2030-01-02 18:30（香港時間）')
    page.get_by_role('checkbox', name='顯示比賽預告').uncheck()
    page.get_by_role('button', name='儲存比賽預告').click()
    page.locator('#dyes').click()
    expect(page.locator('#toast')).to_have_text('已儲存比賽預告')
    assert page.evaluate('promoWrites[1][1]') == {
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
print('PASS 後台贊助同比賽確認、香港時間、開關同錯誤提示')
