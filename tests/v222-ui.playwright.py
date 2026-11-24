"""Offline v222 UI checks. Set SHOT_DIR for screenshots and APP_ROOT for a built bundle."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import os
from pathlib import Path
from threading import Thread

from playwright.sync_api import expect, sync_playwright


ROOT = Path(os.environ.get('APP_ROOT', Path(__file__).resolve().parents[1]))
SHOTS = os.environ.get('SHOT_DIR')


class Handler(SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass


def capture(page, label):
    if SHOTS:
        expect(page.locator('.view.active.fade-in')).to_have_count(0)
        folder = Path(SHOTS)
        folder.mkdir(parents=True, exist_ok=True)
        page.screenshot(path=folder / f'{label}-{page.viewport_size["width"]}.png', scale='css')


def open_fixture(browser, origin, width, height):
    page = browser.new_page(viewport={'width': width, 'height': height}, is_mobile=True,
                            has_touch=True, locale='zh-HK', service_workers='block')
    page.route('**/*', lambda r: r.continue_() if r.request.url.startswith(origin + '/') else r.abort())
    page.goto(origin + '/index.html')
    page.evaluate("""() => {
      state.user = {id:'offline-ui-fixture'};
      window.HKF?.setOwner(state.user.id);
      (window.HKF?.local || localStorage).setItem('hk-fishing-analytics-consent', 'no');
      state.catches = ['黑鱲', '白鱲', '黑鱲', '黑鱲', '白鱲'].map((species, i) => ({
        id: 'fish-' + i, species, weight: .6 + i / 10, isMine:true, spot:'西貢公眾碼頭',
        date: '2026-11-21', time: '10:05'
      }));
      state.trips = [{id:'trip-fixture', spot:'西貢公眾碼頭',
        startedAt:'2026-11-21T00:00:00Z', endedAt:'2026-11-21T03:00:00Z'}];
      window.tripChecks = 0;
      dbFindOpenTrip = async () => { tripChecks++; return {trip:null}; };
      sb = {rpc: async () => ({data:false})};
      showApp();
      setupGlobalHandlers();
      switchView('map');
    }""")
    return page


def check_trip_home(page):
    expect(page.locator('.nav-item.active')).to_have_attribute('data-view', 'trips')
    photo = page.locator('.trip-start-photo')
    expect(photo).to_be_visible()
    assert photo.evaluate('img => img.complete && img.naturalWidth > 0')
    start = page.locator('.start-trip-btn')
    expect(start).to_be_in_viewport(ratio=1)
    assert start.bounding_box()['y'] + start.bounding_box()['height'] < page.locator('#bottom-nav').bounding_box()['y']
    assert page.locator('.trip-start-content').bounding_box()['y'] < photo.bounding_box()['y'] + photo.bounding_box()['height']
    expect(page.locator('#trip-gps-btn')).to_have_count(0)
    assert page.evaluate('!state.tripPicking && !state.activeTrip && tripChecks === 0')


def check_fish(page):
    page.locator('.nav-item[data-view=my]').click()
    log = page.locator('#view-my .stats-row')
    expect(log.locator('.stat-card')).to_have_count(4)
    sprite = log.locator('canvas')
    expect(sprite).to_have_count(1)
    assert sprite.evaluate("""c => getComputedStyle(c).pointerEvents === 'none'
      && c.getContext('2d').getImageData(0, 0, c.width, c.height).data.some(value => value > 0)""")
    expect(sprite).to_have_css('animation-play-state', 'running')
    capture(page, 'catch-log')
    page.locator('.nav-item[data-view=map]').click()
    expect(sprite).to_have_css('animation-play-state', 'paused')

    page.locator('.nav-item[data-view=my]').click()
    page.get_by_role('button', name='我的統計').click()
    stats = page.locator('.ms-wrap')
    expect(stats.locator('canvas')).to_have_count(2)
    expect(stats.locator('.ms-card').first).to_be_visible()
    swimmer = stats.locator('.stats-fish').first
    expect(swimmer).to_have_css('animation-play-state', 'running')
    capture(page, 'my-stats')
    page.emulate_media(reduced_motion='reduce')
    expect(swimmer).to_have_css('animation-play-state', 'paused')
    page.emulate_media(reduced_motion='no-preference')
    page.evaluate("""() => {
      Object.defineProperty(document, 'hidden', {configurable:true, value:true});
      document.dispatchEvent(new Event('visibilitychange'));
    }""")
    expect(swimmer).to_have_css('animation-play-state', 'paused')
    page.evaluate("""() => {
      delete document.hidden;
      document.dispatchEvent(new Event('visibilitychange'));
    }""")
    expect(swimmer).to_have_css('animation-play-state', 'running')
    assert page.evaluate('document.documentElement.scrollWidth === innerWidth')
    page.get_by_role('button', name='近 90 日').click()
    expect(stats.locator('canvas')).to_have_count(2)
    page.get_by_role('button', name='魚種圖鑑').click()
    expect(page.locator('#view-my .stats-fish')).to_have_count(0)


with ThreadingHTTPServer(('127.0.0.1', 0), partial(Handler, directory=ROOT)) as server, sync_playwright() as p:
    Thread(target=server.serve_forever, daemon=True).start()
    origin = f'http://127.0.0.1:{server.server_port}'
    browser = p.chromium.launch(executable_path=os.environ.get('CHROMIUM_PATH'))
    for width, height in ((390, 844), (375, 667), (768, 900)):
        page = open_fixture(browser, origin, width, height)
        map_cta = page.get_by_role('button', name='去開始行程')
        expect(map_cta).to_be_visible()
        if width == 390:
            capture(page, 'map')
        map_cta.click()
        check_trip_home(page)
        if width in (375, 390):
            capture(page, 'trip-home')
        if width == 390:
            check_fish(page)
            record = page.locator('.nav-item[data-view=record]')
            record.click()
            dialog = page.locator('#record-trip-dialog')
            dialog.get_by_role('button', name='取消').click()
            expect(dialog).to_be_hidden()
            expect(page.locator('#view-record')).to_be_visible()
            page.locator('.nav-item[data-view=trips]').click()
            record.click()
            dialog.get_by_role('button', name='開啟行程').click()
            expect(dialog).to_be_hidden()
            check_trip_home(page)
            capture(page, 'trip-after-dialog')
            page.locator('.start-trip-btn').click()
            expect(page.locator('#trip-gps-btn')).to_be_visible()
            assert page.evaluate('tripChecks === 1 && !state.activeTrip')
        page.close()
    browser.close()

print('PASS 地圖同行程彈窗導向、375/390/768px 行程頭圖、像素魚同暫停')
