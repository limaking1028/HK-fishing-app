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
    expect(page.locator('.nav-item.active')).to_have_attribute('data-view', 'home')
    photo = page.locator('.trip-start-photo')
    expect(photo).to_be_visible()
    assert photo.evaluate('img => img.complete && img.naturalWidth > 0')
    start = page.locator('.start-trip-btn')
    expect(start).to_be_in_viewport(ratio=1)
    assert start.bounding_box()['y'] + start.bounding_box()['height'] < page.locator('#bottom-nav').bounding_box()['y']
    assert page.locator('.trip-start-content').bounding_box()['y'] < photo.bounding_box()['y'] + photo.bounding_box()['height']
    expect(page.locator('#trip-gps-btn')).to_have_count(0)
    assert page.evaluate('!state.tripPicking && !state.activeTrip && tripChecks === 1')


def check_fish(page):
    page.evaluate("""() => {
      const original = window.initPixelFish;
      window.initPixelFish = (canvas, options) => {
        if (canvas.matches('.stats-fish')) canvas.fishOptions = options;
        return original(canvas, options);
      };
    }""")
    page.locator('.nav-item[data-view=my]').click()
    log = page.locator('#view-my .stats-row')
    expect(log.locator('.stat-card')).to_have_count(4)
    sprite = log.locator('canvas')
    expect(sprite).to_have_count(1)
    assert sprite.evaluate('canvas => canvas.fishOptions.scale === 1.5')
    assert log.locator('.stat-card').evaluate_all("""cards => cards.every(card =>
      getComputedStyle(card).backgroundImage.includes('rgba(255, 255, 255, 0.24)') &&
      getComputedStyle(card).backgroundColor === 'rgba(0, 0, 0, 0)')""")
    expect(sprite).to_have_css('pointer-events', 'none')
    assert log.evaluate("el => getComputedStyle(el).rowGap === '12px'")
    assert sprite.evaluate("""c => new Promise(resolve => {
      const blank = c.toDataURL();
      setTimeout(() => resolve(c.toDataURL() !== blank), 200);
    })""")
    capture(page, 'catch-log')
    page.locator('.nav-item[data-view=map]').click()
    assert page.evaluate('statsFish === null && biggestFish === null')

    page.locator('.nav-item[data-view=my]').click()
    if SHOTS:
        page.clock.install()
    page.get_by_role('button', name='我的統計').click()
    stats = page.locator('.ms-fish-area')
    expect(stats.locator('canvas')).to_have_count(1)
    assert stats.locator('canvas').evaluate("""c => !c.fishOptions.solid &&
      c.fishOptions.speed === 0.5 && String(c.fishOptions.shapes) === '5,6'""")
    kpis = stats.locator('.ms-kpi')
    expect(kpis).to_have_count(4)
    assert kpis.evaluate_all("""cards => cards.every(card =>
      getComputedStyle(card).backgroundColor === 'rgba(230, 248, 249, 0.14)')""")
    expect(stats.locator('.ms-card')).to_have_count(2)
    expect(stats.locator('.ms-card').last).to_contain_text('每月魚獲')
    page.wait_for_function("""() => {
      const c = document.querySelector('.ms-fish-area canvas');
      return c.width > 0 && c.height > 0 &&
        c.getContext('2d').getImageData(0, 0, c.width, c.height).data.some(value => value > 0);
    }""")
    if SHOTS:
        # Capture during the pass where both sharks are visible through the cards.
        page.clock.run_for(1200)
    capture(page, 'my-stats')
    page.emulate_media(reduced_motion='reduce')
    assert_canvas_still(stats.locator('canvas'))
    page.emulate_media(reduced_motion='no-preference')
    page.evaluate("""() => {
      Object.defineProperty(document, 'hidden', {configurable:true, value:true});
      document.dispatchEvent(new Event('visibilitychange'));
    }""")
    assert_canvas_still(stats.locator('canvas'))
    page.evaluate("""() => {
      delete document.hidden;
      document.dispatchEvent(new Event('visibilitychange'));
    }""")
    assert page.evaluate('document.documentElement.scrollWidth === innerWidth')
    page.get_by_role('button', name='近 90 日').click()
    page.get_by_role('button', name='魚種圖鑑').click()
    expect(page.locator('#view-my .stats-fish')).to_have_count(0)
    assert page.evaluate('statsFish === null')


def assert_canvas_still(canvas):
    assert canvas.evaluate("""async c => {
      await new Promise(resolve => setTimeout(resolve, 70));
      const pixels = c.toDataURL();
      await new Promise(resolve => setTimeout(resolve, 150));
      return pixels === c.toDataURL();
    }""")


def check_record_form(page):
    page.locator('.nav-item[data-view=record]').click()
    page.locator('#record-trip-dialog').get_by_role('button', name='取消').click()
    form = page.locator('.record-form-card')

    def check():
        expect(page.locator('#view-record .record-hero')).to_have_count(0)
        weight = page.locator('#view-record #catch-weight')
        weight_summary = page.locator('#view-record .catch-weight-later > summary')
        expect(weight).to_be_hidden()
        weight_summary.click()
        expect(weight).to_be_visible()
        weight_summary.click()
        page.evaluate('window.scrollTo(0, 0)')
        assert page.locator('#app').evaluate("""app => {
          const scene = getComputedStyle(app, '::before');
          return scene.position === 'fixed' && scene.backgroundSize.includes('100% auto') &&
            scene.backgroundPosition.includes('50% 0%') &&
            scene.backgroundImage.includes('leaderboard-' + app.dataset.lbSky + '.webp');
        }""")
        page.wait_for_function("""() => {
          const card = document.querySelector('.record-form-card');
          const grid = card.querySelector('#species-selector > .sp-grid');
          const style = getComputedStyle(card);
          const edge = parseFloat(style.getPropertyValue('--record-glass-end'));
          return style.backdropFilter.includes('blur(18px)') &&
            style.backgroundColor === 'rgba(3, 24, 40, 0.48)' &&
            Math.abs(edge - (grid.getBoundingClientRect().top - card.getBoundingClientRect().top)) < 1;
        }""")
        expect(form).to_be_in_viewport()
        expect(page.locator('#view-record > .record-photos:first-child + .record-form-card')).to_have_count(1)
        expect(page.locator('#species-selector')).to_be_in_viewport()

    check()
    capture(page, 'record-no-trip')
    page.evaluate("""() => {
      state.activeTrip = {id:'active-fixture', spot:'西貢公眾碼頭', startedAt:new Date().toISOString()};
      renderRecordView();
      renderActiveTripBanner();
    }""")
    expect(page.locator('#active-trip-banner .active-trip-banner')).to_be_visible()
    check()
    capture(page, 'record-with-trip')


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
        expect(page.locator('#trip-gps-btn')).to_be_visible()
        expect(page.locator('.trip-start-photo, .start-trip-btn')).to_have_count(0)
        assert page.evaluate('state.tripPicking && tripChecks === 1')
        page.locator('#view-trips').get_by_role('button', name='取消').click()
        expect(map_cta).to_be_visible()
        assert page.evaluate("state.view === 'map' && !state.tripPickingFromView")
        page.evaluate('goToTripsHome()')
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
            page.locator('.nav-item[data-view=home]').click()
            page.get_by_role('button', name='快速釣魚').click()
            expect(page.locator('#trip-gps-btn')).to_be_visible()
            expect(page.locator('.start-trip-btn')).to_have_count(0)
            assert page.evaluate('tripChecks === 2 && !state.activeTrip')
            record.click()
            dialog.get_by_role('button', name='開啟行程').click()
            expect(dialog).to_be_hidden()
            expect(page.locator('#trip-gps-btn')).to_be_visible()
            expect(page.locator('.start-trip-btn')).to_have_count(0)
            assert page.evaluate('tripChecks === 3 && !state.activeTrip')
            capture(page, 'trip-after-dialog')
            page.evaluate('cancelTripPick()')
            expect(page.locator('#view-record.active')).to_be_visible()
            expect(dialog).to_be_hidden()
            page.evaluate('goToTripsHome()')
            page.locator('.start-trip-btn').click()
            expect(page.locator('#trip-gps-btn')).to_be_visible()
            assert page.evaluate('tripChecks === 4 && !state.activeTrip')
            page.evaluate('cancelTripPick()')
        if width in (375, 390):
            check_record_form(page)
        page.close()
    browser.close()

print('PASS 地圖同行程彈窗導向、375/390/768px 行程頭圖、像素魚同暫停')
