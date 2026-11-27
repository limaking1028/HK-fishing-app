"""Offline iOS and browser rendering of the v216 login and guest share pages."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import os
from pathlib import Path
from threading import Thread

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
APP_ROOT = Path(os.environ.get('APP_ROOT', ROOT))
NATIVE = "window.Capacitor={isNativePlatform:()=>true,getPlatform:()=>'ios',Plugins:{App:{addListener(){}}}};"
SDK = """
window.supabase = {createClient: () => ({
  auth: {getSession: async () => ({data:{session:null}}), onAuthStateChange: () => ({})},
  rpc: async name => ({data: name === 'share_catch_get' ? {
    species:'泥鯭', weight_kg:1.2, area:'示範海岸', date:'2026-11-15'
  } : null})
})};
"""
HINT = 'iPhone 有 App，未下載都可以先睇潮汐同天氣'


class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass


def absent_download(scope):
    assert '下載' not in scope.inner_text()
    expect(scope.locator('a[href*="apps.apple.com"]')).to_have_count(0)


with ThreadingHTTPServer(('127.0.0.1', 0), partial(QuietHandler, directory=APP_ROOT)) as server, sync_playwright() as p:
    Thread(target=server.serve_forever, daemon=True).start()
    origin = f'http://127.0.0.1:{server.server_port}'
    browser = p.chromium.launch()
    for native in (False, True):
        context = browser.new_context(**p.devices['iPhone 13'], service_workers='block')
        if native:
            context.add_init_script(NATIVE)
        page = context.new_page()
        errors, backend = [], []
        page.on('pageerror', lambda error: errors.append(str(error)))

        def route(request):
            url = request.request.url
            if url.startswith(origin + '/'):
                return request.continue_()
            if '/@supabase/supabase-js@2' in url:
                return request.fulfill(content_type='application/javascript', body=SDK)
            if '.supabase.co/' in url:
                backend.append(url)
            return request.abort()

        page.route('**/*', route)
        page.goto(origin + '/index.html?c=testShare123')
        share = page.locator('#import-modal')
        expect(share).to_be_visible()
        expect(share).to_contain_text('泥鯭')
        expect(share.get_by_role('button', name='先睇潮汐同天氣')).to_be_visible()
        if native:
            assert page.evaluate('authLib.isNativeIOS() && downloadTarget() === null')
            absent_download(share)
            share.get_by_role('button', name='登入／註冊，記低你自己條魚').click()
            expect(page.locator('#auth-apple-btn')).to_be_visible()
            absent_download(page.locator('#login-screen'))
            print('PASS native iOS share and login have no download copy or App Store link')
        else:
            assert page.evaluate('!authLib.isNativeIOS()')
            expect(share.get_by_role('link', name='下載釣港 App')).to_have_attribute('href', 'https://apps.apple.com/hk/app/id6829719028')
            share.get_by_role('button', name='已有帳戶？登入').click()
            expect(page.locator('#auth-apple-btn')).to_be_hidden()
            expect(page.locator('.login-subtitle')).to_contain_text(HINT)
            print('PASS iPhone browser keeps download CTA and login hint')
        expect(page.locator('.login-subtitle')).to_contain_text('記低每條魚獲、同釣友鬥排行榜')
        assert not errors and not backend, (errors, backend)
        context.close()
    browser.close()
    server.shutdown()

pbx = (ROOT / 'ios/App/App.xcodeproj/project.pbxproj').read_text()
assert pbx.count('TARGETED_DEVICE_FAMILY = "1";') == 2 and '"1,2"' not in pbx
print('PASS Xcode project remains iPhone only')
