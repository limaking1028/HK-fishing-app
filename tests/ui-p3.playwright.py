"""Phase 3 mobile styling and behavior, with the Phase 2 account and weather fixtures."""
from datetime import datetime
from functools import partial
from http.server import ThreadingHTTPServer
import os
from pathlib import Path
import runpy
from threading import Thread

from playwright.sync_api import expect, sync_playwright

from ui_glass import measure_glass_contrast, viewport_blurs

ROOT = Path(__file__).resolve().parents[1]
P2 = runpy.run_path(str(Path(__file__).with_name('ui-p2.playwright.py')))
make_page = P2['make_page']
active_view = P2['active_view']
UPLOAD = 'https://fixture-assets.invalid/catch.webp'
SHOTS = os.getenv('UI_P3_SHOTS')
AUDIT_FAILURES = []

if tiles := os.getenv('UI_P3_MAP_TILES'):
    os.environ['UI_P2_MAP_TILES'] = tiles


def screenshot(page, name):
    if not SHOTS:
        return
    folder = Path(SHOTS)
    folder.mkdir(parents=True, exist_ok=True)
    size = page.viewport_size
    page.screenshot(path=folder / f'{name}-{size["width"]}x{size["height"]}.png',
                    animations='disabled', scale='css')


def audit_view(page, view, name, *, primary):
    view_id = view.get_attribute('id')
    strong = view_id in ('view-home', 'view-my')
    if strong:
        blurs = viewport_blurs(page)
        assert len(blurs) <= 8, (name, blurs)
    else:
        assert P2['visible_blurs'](page) <= 3, name
    assert page.evaluate('document.documentElement.scrollWidth === document.documentElement.clientWidth'), name
    problems = view.evaluate("""(view, {primary, strong}) => {
      const shown = el => el.getClientRects().length && getComputedStyle(el).visibility === 'visible';
      const issue = (el, actual) => [el.className || el.id || el.tagName, el.textContent.trim().slice(0, 40), actual];
      const problems = [];
      if (view.scrollWidth > view.clientWidth + 1) problems.push(['view width', view.scrollWidth, view.clientWidth]);
      const walker = document.createTreeWalker(view, NodeFilter.SHOW_TEXT);
      const bounds = view.getBoundingClientRect();
      while (walker.nextNode()) {
        const node = walker.currentNode, el = node.parentElement;
        if (!node.textContent.trim() || el.closest('svg, script, style, option') || !shown(el)) continue;
        const style = getComputedStyle(el);
        if (parseFloat(style.fontSize) < 13) problems.push(issue(el, style.fontSize));
        if (el.closest('.tide-hours, .leaflet-map-pane')) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        for (const box of range.getClientRects()) {
          if (box.left < bounds.left - 1 || box.right > bounds.right + 1) problems.push(issue(el, 'text overflow'));
        }
      }
      for (const el of view.querySelectorAll('button, [role=button], img[data-zoom], input:not([type=hidden],[type=file]), select, textarea')) {
        if (!shown(el)) continue;
        const {width, height} = el.getBoundingClientRect();
        if (Math.min(width, height) < 43.9) problems.push(issue(el, [width, height]));
      }
      const channels = value => value.match(/[\\d.]+/g).map(Number);
      const over = (fg, bg) => bg.map((b, i) => fg[i] * (fg[3] ?? 1) + b * (1 - (fg[3] ?? 1)));
      const luma = rgb => rgb.reduce((sum, v, i) => {
        const c = v / 255;
        return sum + (c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4) * [.2126, .7152, .0722][i];
      }, 0);
      for (const el of view.querySelectorAll(primary)) {
        if (!shown(el)) continue;
        const style = getComputedStyle(el);
        if (parseFloat(style.fontSize) < 15) problems.push(issue(el, style.fontSize));
        if (strong) continue;
        const surfaces = [];
        for (let ancestor = el; ancestor && ancestor !== view; ancestor = ancestor.parentElement) {
          const surface = channels(getComputedStyle(ancestor).backgroundColor);
          if (surface[3] !== 0) surfaces.push(surface);
        }
        const bg = surfaces.reverse().reduce((base, surface) => over(surface, base), [197, 232, 241]);
        const [fgL, bgL] = [luma(over(channels(style.color), bg)), luma(bg)];
        const ratio = (Math.max(fgL, bgL) + .05) / (Math.min(fgL, bgL) + .05);
        if (ratio < 4.5) problems.push(issue(el, ratio.toFixed(2)));
      }
      return problems;
    }""", {'primary': primary, 'strong': strong})
    if strong:
        selectors = ', '.join(f'#{view_id} {part.strip()}' for part in primary.split(','))
        ratio, element, label = measure_glass_contrast(page, selectors, whole_view=True)
        if ratio < 4.5:
            problems.append([element, label, f'{ratio:.2f}:1'])
    if problems:
        AUDIT_FAILURES.append((name, problems[:18]))


def verify_photo(page, card):
    upload = card.locator('.catch-fish-icon img.ui-catch-upload')
    expect(upload).to_have_css('object-fit', 'cover')
    expect(upload).to_have_css('object-position', '50% 50%')
    page.wait_for_function("document.querySelector('.catch-card .ui-catch-upload')?.naturalWidth > 0")
    assert upload.evaluate("""img => {
      const frame = img.parentElement.getBoundingClientRect(), rendered = img.getBoundingClientRect();
      return Math.abs(rendered.width - frame.width) < 1 && Math.abs(rendered.height - frame.height) < 1 &&
        Math.abs(rendered.width / rendered.height - 4 / 3) < .03;
    }""")
    upload.click()
    zoom = page.locator('#photo-zoom img')
    expect(zoom).to_be_visible()
    expect(zoom).to_have_css('object-fit', 'contain')
    page.wait_for_function("document.querySelector('#photo-zoom img')?.naturalWidth > 0")
    assert zoom.evaluate("img => Math.abs(img.width / img.height - img.naturalWidth / img.naturalHeight) < .02")
    page.keyboard.press('Escape')
    expect(zoom).to_have_count(0)


def test_personal(page):
    page.locator('#bottom-nav [data-view=my]').click()
    view = active_view(page, 'my')
    tabs = view.locator('.my-sub-tabs .ui-seg-btn')
    expect(tabs).to_have_text(['魚獲記錄', '魚種圖鑑', '我的統計'])
    for index, name in enumerate(('my-log', 'my-pokedex', 'my-stats')):
        tabs.nth(index).click()
        for i, tab in enumerate(tabs.all()):
            expect(tab).to_have_attribute('aria-pressed', str(i == index).lower())
        expect(view.get_by_role('button', name='我的行程', exact=True)).to_be_visible()
        screenshot(page, name)
        if index == 0:
            expect(view.locator('.stat-card')).to_have_count(4)
            if SHOTS:
                view.locator('.biggest-card').evaluate("el => el.scrollIntoView({block:'center'})")
            screenshot(page, 'my-log-detail')
            view.get_by_role('button', name='全部記錄', exact=False).click()
            first = view.locator('.catch-card').first
            expect(first).to_be_visible()
            verify_photo(page, first)
            expect(view.locator('.catch-card img[data-base]').first).to_have_css('object-fit', 'contain')
            audit_view(page, view, name, primary='.stat-value, .catch-weight, .catch-species, .collapsible-title')
        elif index == 1:
            expect(view.locator('.pokedex-photo img').first).to_have_css('object-fit', 'contain')
            expect(view.locator('.pokedex-card.locked').first).to_have_css('filter', 'grayscale(1)')
            audit_view(page, view, name, primary='.pokedex-name, .pokedex-pb')
        else:
            expect(view.locator('.ms-kpi')).to_have_count(4)
            audit_view(page, view, name, primary='.ms-kpi b, .ms-name, .ms-val, .ms-card h3')
    view.get_by_role('button', name='我的行程', exact=True).click()


def test_trips_and_record(page):
    trips = active_view(page, 'trips')
    expect(trips.locator('.start-trip-btn')).to_have_count(0)
    expect(trips.locator('.trip-card .trip-card-time').last).to_contain_text('14/11 09:00')
    screenshot(page, 'trip-history')
    audit_view(page, trips, 'trip-history', primary='.trip-card-title')
    trips.locator('.trip-card').first.click()
    screenshot(page, 'trip-detail')
    audit_view(page, trips, 'trip-detail', primary='.trip-detail-title, .trip-stat-num, .trip-catch-mini-species')
    page.evaluate("state.justEndedTripId = state.tripDetailId; renderTripsView()")
    expect(trips.get_by_role('heading', name='行程已結束')).to_be_visible()
    screenshot(page, 'trip-ended')
    trips.get_by_role('button', name='← 返回行程列表').click()
    trips.get_by_role('button', name='‹ 返回').click()
    active_view(page, 'my')
    page.locator('#bottom-nav [data-view=home]').click()
    page.locator('.ui-home-hero').click()
    expect(trips.locator('.start-trip-btn')).to_have_count(1)
    expect(trips.locator('#trip-gps-btn')).to_have_count(0)
    assert page.evaluate('geoCalls === 0 && !state.activeTrip')
    screenshot(page, 'trip-normal')
    audit_view(page, trips, 'trip-normal', primary='.trip-start-heading, .trip-card-title')
    trips.locator('.start-trip-btn').click()
    for selector in ('#trip-gps-btn', '#trip-method-select', '#trip-bait-select', 'button[onclick="confirmStartTrip();"]'):
        expect(trips.locator(selector)).to_have_count(1)
    audit_view(page, trips, 'trip-picker', primary='.trip-picker h2, .trip-picker label')
    screenshot(page, 'trip-picker')
    trips.get_by_role('button', name='取消').click()
    page.locator('#bottom-nav [data-view=record]').click()
    dialog = page.locator('#record-trip-dialog')
    expect(dialog).to_be_visible()
    dialog.get_by_role('button', name='取消').click()
    record = active_view(page, 'record')
    for selector in ('button[onclick="submitCatch()"]', '#catch-weight', '#catch-upload', '#proof-upload'):
        expect(record.locator(selector)).to_have_count(1)
    picker = record.locator('#species-selector .sp-card')
    assert picker.count() > 1
    assert picker.evaluate_all("cards => new Set(cards.map(card => card.dataset.species)).size === cards.length")
    audit_view(page, record, 'record', primary='.form-label, #catch-weight, .upload-icon, .gps-auto-title')
    for field in record.locator('input.form-input, .form-select, .form-textarea, .weight-unit-select').all():
        if field.is_visible():
            expect(field).to_have_css('font-size', '16px')
    screenshot(page, 'record')
    picker.first.locator('.sp-name').click()
    expect(picker).to_have_count(1)
    if SHOTS:
        record.locator('#catch-upload').evaluate("el => el.scrollIntoView({block:'center'})")
    screenshot(page, 'record-photos')

    page.evaluate("""() => {
      state.activeTrip = {id:'record-gps-fixture', startedAt:new Date().toISOString(), spot:'示範行程'};
      renderRecordView();
      renderActiveTripBanner();
    }""")
    gps = record.locator('#gps-btn')
    expect(gps).to_have_class('gps-btn gps-btn-secondary')
    expect(gps).to_have_text('啟用 GPS 定位（選填）')
    expect(gps).to_have_css('font-size', '15px')
    assert page.evaluate('state.activeTrip.latitude == null && geoCalls === 0')
    audit_view(page, record, 'record with active trip', primary='#gps-btn, .form-label, .gps-auto-title')
    page.evaluate('state.activeTrip = null; renderActiveTripBanner()')


def test_map(page):
    page.evaluate("""() => {
      const other = state.catches.find(c => !c.isMine && !c.isDemo);
      Object.assign(other, {latitude: 22.234567, longitude: 114.345678});
      if (!L || !window.fixtureTiles) return;
      L.Map.mergeOptions({fadeAnimation:false});
      const tileLayer = L.tileLayer;
      L.tileLayer = (_, options) => tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',
        {...options, attribution:'© OpenStreetMap contributors'});
    }""")
    page.locator('#bottom-nav [data-view=map]').click()
    view = active_view(page, 'map')
    page.wait_for_function('mapMarkers.length === 1')
    expect(view.locator('.map-stats')).to_contain_text('已記錄 1 個 GPS 點')
    expect(view.locator('.tide-card, .weather-card')).to_have_count(0)
    assert page.evaluate("""() => mapMarkers[0].getPopup().getContent().includes('只限自己嘅釣點') &&
      !mapMarkers[0].getPopup().getContent().includes('別人嘅釣點')""")
    expect(view).not_to_contain_text('22.234567')
    if tiles:
        page.wait_for_function("""() => [...document.querySelectorAll('#map-canvas img.leaflet-tile-loaded')]
          .some(tile => tile.naturalWidth && getComputedStyle(tile).opacity === '1')""")
        if SHOTS:
            view.locator('.leaflet-control-attribution').evaluate("""el => {
              const navTop = document.getElementById('bottom-nav').getBoundingClientRect().top;
              window.scrollBy(0, Math.max(0, el.getBoundingClientRect().bottom - navTop + 8));
            }""")
    audit_view(page, view, 'map', primary='.loc-title, .map-overlay-title, .map-stat-value')
    screenshot(page, 'map')


def test_weather(page, check):
    nav = page.locator('#bottom-nav [data-view=home]')
    nav.click()
    home = active_view(page, 'home')
    expect(home).not_to_contain_text('浪高')
    expect(home).not_to_contain_text('釣況指數')
    expect(home.locator('.ui-home-condition')).to_have_text('晴')
    expect(home.locator('[data-weather=sun]')).to_be_visible()
    home.locator('.ui-summary-link').click()
    weather = active_view(page, 'weather')
    weather.get_by_role('button', name='潮汐', exact=True).click()
    expect(weather.locator('.tide-card')).to_have_count(12)
    audit_view(page, weather, 'tide', primary='.tide-card-name, .tide-card-now-h, .tide-card-next b, .tide-hours b')
    assert weather.locator('.tide-source').last.inner_text().startswith('潮汐預測（天文潮）由香港天文台提供')
    screenshot(page, 'tide')
    tab = weather.get_by_role('button', name='天氣', exact=True)
    tab.click()
    first = weather.locator('.weather-card').filter(has_text='鰂魚涌')
    expect(weather.locator('.weather-card')).to_have_count(12)
    expect(first.locator('.weather-card-desc')).to_have_text('晴')
    expect(first.locator('.weather-card-icon')).to_have_text('☀️')
    expect(first.locator('.weather-card-score-val')).to_have_text('95')
    expect(first.locator('.weather-card-score-lbl')).to_have_text('極佳')
    audit_view(page, weather, 'weather', primary='.weather-card-name, .weather-card-temp, .weather-card-score-val, .weather-metric-val')
    screenshot(page, 'weather-day')

    nav.click()
    page.clock.set_fixed_time(datetime.fromisoformat('2026-11-15T21:30:00+08:00'))
    page.evaluate('renderHomeView()')
    expect(home.locator('.ui-home-condition')).to_have_text('天晴（夜間）')
    expect(home.locator('[data-weather=moon]')).to_be_visible()
    expect(home.locator('.ui-home-condition')).not_to_contain_text('☀️')
    night_label = home.locator('.ui-home-condition > span')
    assert night_label.evaluate("""el => {
      const label = el.firstChild, range = document.createRange();
      const lines = [...label.textContent].map((_, i) => {
        range.setStart(label, i);
        range.setEnd(label, i + 1);
        return range.getBoundingClientRect().top;
      });
      const maxLines = innerWidth >= 390 ? 1 : 2;
      return parseFloat(getComputedStyle(el).fontSize) >= 13 &&
        new Set(lines).size <= maxLines && new Set(lines.slice(-4)).size === 1;
    }""")
    screenshot(page, 'home-night')
    home.locator('.ui-summary-link').click()
    tab.click()
    expect(first.locator('.weather-card-desc')).to_have_text('天晴（夜間）')
    expect(first.locator('.weather-card-icon [data-weather=moon]')).to_be_visible()
    expect(first.locator('.weather-card-icon')).not_to_contain_text('☀️')
    expect(first.locator('.weather-card-score-val')).to_have_text('95')
    screenshot(page, 'weather-night')

    check['weather_code'] = 2
    page.clock.set_fixed_time(datetime.fromisoformat('2026-11-15T22:01:00+08:00'))
    nav.click()
    expect(home.locator('.ui-home-condition')).to_have_text('多雲')
    expect(home.locator('[data-weather=moon]')).to_be_visible()
    home.locator('.ui-summary-link').click()
    tab.click()
    expect(first.locator('.weather-card-desc')).to_have_text('多雲')
    expect(first.locator('.weather-card-icon')).to_have_text('⛅')


def exercise(browser, origin, size):
    page, check = make_page(browser, origin, size)
    active_view(page, 'home')
    assert page.title() == '釣港 v216'
    page.emulate_media(reduced_motion='reduce')
    page.route(UPLOAD, lambda route: route.fulfill(path=ROOT / 'photos/黑鱲.webp'))
    page.evaluate("""tileFixture => {
      state.catches.find(c => c.id === 'newest').tripId = 'ended-fixture';
      state.catches.find(c => c.id === 'early-time').photoUrl = 'https://fixture-assets.invalid/catch.webp';
      state.founderNo = 1;
      state.founderRemaining = 98;
      window.fixtureTiles = tileFixture;
    }""", bool(tiles))
    AUDIT_FAILURES.clear()
    test_personal(page)
    test_trips_and_record(page)
    test_map(page)
    test_weather(page, check)
    assert not AUDIT_FAILURES, AUDIT_FAILURES
    assert not check['errors'] and not check['supabase'], check
    page.close()

    page, check = make_page(browser, origin, size, logged_in=False, path='#styleguide')
    specimens = page.locator('.ui-p3-specimens').first
    expect(specimens.locator('[data-component]')).to_have_count(5)
    if SHOTS:
        specimens.evaluate("el => el.scrollIntoView({block:'start'})")
    screenshot(page, 'styleguide')
    assert not check['errors'] and not check['supabase'], check
    page.close()


if __name__ == '__main__':
    assert (ROOT / 'sw.js').read_text().startswith("const CACHE = 'hk-fishing-v216'")
    with ThreadingHTTPServer(('127.0.0.1', 0), partial(P2['QuietHandler'], directory=ROOT)) as server, sync_playwright() as p:
        Thread(target=server.serve_forever, daemon=True).start()
        origin = f'http://127.0.0.1:{server.server_port}'
        browser = p.chromium.launch()
        for size in ((390, 844), (360, 740)):
            exercise(browser, origin, size)
            print(f'PASS {size[0]}×{size[1]}: personal views, form, trips, private map, night weather, and styleguide')
        browser.close()
