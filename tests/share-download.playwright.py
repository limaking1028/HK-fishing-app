"""Exercise share and guest flows with an offline Supabase fixture."""
import functools
import http.server
import json
import threading
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
SHOTS = ROOT / 'docs/screenshots/share-download'
APP_STORE = 'https://apps.apple.com/hk/app/id6829719028'
TOKEN = 'testShare123'
CATCH = {
    'species': '黃腳鱲', 'icon': '🐠', 'weight_kg': 1.25, 'area': '馬灣',
    'date': '2026-11-21', 'ranks': [{'period': 'month', 'rank': 3}],
    'username': 'private-owner', 'notes': 'private-notes',
    'latitude': 22.123456, 'longitude': 114.123456, 'photo': '/private-photo.jpg',
}
PROFILE = {'id': 'fixture-user', 'display_name': '測試釣友'}
FIXTURE = """
({ loggedIn, profile, token, fish }) => {
  localStorage.setItem('hkf-tutorial-seen', '1');
  localStorage.setItem('hk-fishing-analytics-consent', 'no');
  window.fixtureCalls = [];
  window.supabase = { createClient: () => ({
    auth: {
      getSession: async () => ({ data: { session: loggedIn ? { user: profile } : null } }),
      onAuthStateChange: () => ({}),
    },
    rpc: async (name, args) => {
      window.fixtureCalls.push(name);
      if (name === 'share_catch_get') return { data: args.p_token === token ? fish : null };
      if (name === 'ai_training_consent_get') return { data: [{ consent: false, version: '2026-12-12', updated_at: '2026-12-12T00:00:00Z' }] };
      return { data: [] };
    },
    from: table => {
      const query = {
        maybeSingle: async () => ({ data: table === 'users' ? profile : null }),
        then: resolve => resolve({ data: [] }),
      };
      for (const method of ['select', 'eq', 'or', 'order', 'is', 'limit', 'gte', 'in']) {
        query[method] = () => query;
      }
      return query;
    },
  }) };
}
"""


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass


def assert_no_download(page, scope):
    expect(scope.locator('.app-download-link')).to_have_count(0)
    assert '下載' not in scope.inner_text()
    assert '唔使安裝' not in page.locator('body').inner_text()


def screenshot(page, name):
    page.screenshot(path=SHOTS / f'{name}.png', animations='disabled', scale='css')


def run(server):
    origin = f'http://127.0.0.1:{server.server_port}'
    base = f'{origin}/index.html'
    share_url = f'{base}?c={TOKEN}'
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        for scenario, device, logged_in in [
            ('iphone', 'iPhone 13', False),
            ('android', 'Pixel 7', False),
            ('twa', 'Pixel 7', False),
            ('signed-in', 'iPhone 13', True),
        ]:
            settings = {**playwright.devices[device], 'viewport': {'width': 390, 'height': 844}}
            context = browser.new_context(**settings, service_workers='block')
            prod_requests = []
            page_errors = []

            def route(request_route):
                url = urlsplit(request_route.request.url)
                if url.hostname and url.hostname.endswith('.supabase.co'):
                    prod_requests.append(url.path)
                if f'{url.scheme}://{url.netloc}' == origin:
                    request_route.continue_()
                else:
                    request_route.abort()

            context.route('**/*', route)
            fixture = dict(loggedIn=logged_in, profile=PROFILE, token=TOKEN, fish=CATCH)
            context.add_init_script(f'({FIXTURE})({json.dumps(fixture)})')
            if scenario == 'twa':
                context.add_init_script("sessionStorage.setItem('twa', '1')")
            page = context.new_page()
            page.on('pageerror', lambda error: page_errors.append(str(error)))
            page.goto(share_url)
            modal = page.locator('#import-modal')
            expect(modal).to_be_visible()
            for value in ('黃腳鱲', '1.25', '馬灣', '今個月', '#3'):
                expect(modal).to_contain_text(value)
            for private in ('private-owner', 'private-notes', '22.123456', '114.123456'):
                expect(modal).not_to_contain_text(private)
            expect(modal.locator('img')).to_have_count(0)
            assert page.evaluate("fixtureCalls.includes('share_catch_get')")

            if scenario == 'iphone':
                expect(modal.get_by_role('heading', name='釣港', exact=True)).to_be_visible()
                link = modal.get_by_role('link', name='下載釣港 App', exact=False)
                expect(link).to_have_attribute('href', APP_STORE)
                expect(link).to_have_attribute('target', '_blank')
                expect(link).to_have_attribute('rel', 'noopener')
                screenshot(page, 'iphone-share')
                modal.get_by_role('button', name='先睇潮汐同天氣').click()
                expect(modal).to_be_hidden()
                expect(page.locator('#view-weather [data-tab="tide"]')).to_have_attribute('aria-pressed', 'true')
                page.locator('.nav-item[data-view="community"]').click()
                page.locator('#view-community').get_by_role('button', name='排行榜', exact=True).click()
                prompt = page.locator('#view-leaderboard .guest-login-prompt')
                expect(prompt).to_contain_text('呢個功能要用釣港 App')
                expect(prompt).to_contain_text('未下載都可以先睇潮汐同天氣')
                download = prompt.get_by_role('link', name='下載釣港 App')
                tide = prompt.get_by_role('button', name='睇潮汐')
                expect(download).to_have_attribute('href', APP_STORE)
                expect(download).to_have_css('text-decoration-line', 'none')
                assert abs(download.bounding_box()['width'] - tide.bounding_box()['width']) <= 2
                screenshot(page, 'iphone-guest-prompt')
                prompt.get_by_role('button', name='已有帳戶？登入').click()
                expect(page.locator('.login-subtitle')).to_contain_text('iPhone 有 App，未下載都可以先睇潮汐同天氣')
                expect(page.get_by_role('button', name='唔登入，先睇潮汐同天氣 →')).to_be_visible()
                screenshot(page, 'iphone-login')
            elif scenario in ('android', 'twa'):
                assert_no_download(page, modal)
                login = modal.get_by_role('button', name='登入／註冊，記低你自己條魚')
                expect(login).to_be_visible()
                if scenario == 'android':
                    screenshot(page, 'android-share')
                    login.click()
                    expect(page.locator('#auth-google-btn')).to_be_visible()
                    assert_no_download(page, page.locator('#login-screen'))
                else:
                    modal.get_by_role('button', name='先睇潮汐同天氣').click()
                    page.locator('.nav-item[data-view="community"]').click()
                    page.locator('#view-community').get_by_role('button', name='排行榜', exact=True).click()
                    prompt = page.locator('#view-leaderboard .guest-login-prompt')
                    expect(prompt).to_contain_text('登入後先可以用呢個功能')
                    expect(prompt.get_by_role('button', name='登入／註冊')).to_be_visible()
                    expect(prompt.get_by_role('button', name='睇潮汐')).to_be_visible()
                    assert_no_download(page, prompt)
                    screenshot(page, 'twa-guest-prompt')
            else:
                assert_no_download(page, modal)
                modal.get_by_role('button', name='打開 App').click()
                expect(modal).to_be_hidden()
                page.locator('.nav-item[data-view="record"]').click()
                page.locator('#record-trip-dialog').get_by_role('button', name='取消').click()
                record = page.locator('#view-record.active')
                expect(record.locator('#species-selector')).to_be_visible()
                record.locator('.catch-weight-later summary').click()
                expect(record.locator('#catch-weight')).to_be_visible()
                page.locator('.nav-item[data-view="community"]').click()
                page.locator('#view-community').get_by_role('button', name='排行榜', exact=True).click()
                expect(page.locator('#view-leaderboard')).to_contain_text('暫無排行榜數據')
                assert page.evaluate("fixtureCalls.includes('lb_biggest')")
                expect(page.locator('.app-download-link')).to_have_count(0)

            assert not prod_requests, prod_requests
            assert not page_errors, page_errors
            context.close()
            print(f'PASS {scenario}')


if __name__ == '__main__':
    SHOTS.mkdir(parents=True, exist_ok=True)
    handler = functools.partial(QuietHandler, directory=ROOT)
    with http.server.ThreadingHTTPServer(('127.0.0.1', 0), handler) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            run(server)
        finally:
            server.shutdown()
