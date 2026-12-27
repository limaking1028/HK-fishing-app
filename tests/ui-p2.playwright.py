"""Phase 2 mobile UI, with local tides and mocked account and weather data."""
from datetime import datetime
from functools import partial
from hashlib import sha256
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
import json
import os
from pathlib import Path
import re
from threading import Thread
from urllib.parse import parse_qs, urlsplit

from PIL import Image
from playwright.sync_api import expect, sync_playwright

from ui_glass import measure_glass_contrast, open_my_settings, viewport_blurs


ROOT = Path(__file__).resolve().parents[1]
PROFILE = {'id': 'ui-p2-fixture', 'display_name': '示範釣友'}
TOKEN = 'DemoFish0001'
PRIVATE_SPOT = '只限自己嘅釣點'
HOME_SHORTCUTS = ['釣港圈', '我的行程', '我的統計', '漁具店・船家']
QUICK_FISHING = '快速釣魚，直接開始 GPS 定位'
TIDE_TIME = re.compile(r'^(明日 )?\d{2}:\d{2}$')
CATCHES = [
    {'id': 'early-time', 'user_id': PROFILE['id'], 'species': '泥鯭', 'weight_kg': 0.6,
     'date': '2026-11-15', 'time': '07:20', 'spot': PRIVATE_SPOT, 'spot_area': '私密區',
     'photo_url': 'photos/泥鯭.webp'},
    {'id': 'newest', 'user_id': PROFILE['id'], 'species': '黑鱲', 'weight_kg': 1.20958,
     'date': '2026-11-15', 'time': '10:20', 'spot': PRIVATE_SPOT, 'latitude': 22.2851,
     'longitude': 114.2152, 'photo_url': 'photos/黑鱲.webp'},
    {'id': 'other', 'user_id': 'other-fixture', 'species': '別人嘅魚', 'weight_kg': 99,
     'date': '2026-11-15', 'time': '21:00', 'spot': '別人嘅釣點'},
    {'id': 'demo', 'user_id': None, 'species': '示範魚獲', 'weight_kg': 99,
     'date': '2026-11-15', 'time': '22:00', 'spot': '示範釣點'},
    {'id': 'previous-day', 'user_id': PROFILE['id'], 'species': '黃腳鱲', 'weight_kg': 0.9,
     'date': '2026-11-14', 'time': '21:00', 'spot': PRIVATE_SPOT},
    {'id': 'too-old', 'user_id': PROFILE['id'], 'species': '石狗公', 'weight_kg': 0.5,
     'date': '2026-11-13', 'time': '21:00', 'spot': PRIVATE_SPOT},
]
TRIPS = [{'id': 'ended-fixture', 'user_id': PROFILE['id'], 'spot': '示範已結束行程',
          'started_at': '2026-11-14T01:00:00Z', 'ended_at': '2026-11-14T03:00:00Z'}]
FIXTURE = """
({profile, catches, trips, token}) => {
  window.geoCalls = 0;
  if (profile) localStorage.setItem('hk-push-asked:' + profile.id, '1');
  Object.defineProperty(navigator, 'geolocation', {value:{
    getCurrentPosition: (_ok, fail) => { geoCalls++; fail({code:1, message:'fixture'}); }
  }});
  localStorage.setItem('sw-cleared-v106', '1');
  localStorage.setItem('hk-fishing-analytics-consent', 'no');
  localStorage.setItem('hkf-tutorial-seen', '1');
  localStorage.setItem('hk_fishing_weight_unit', 'jin');
  window.rpcCalls = [];
  window.tripQueries = [];
  window.supabase = {createClient: () => ({
    auth: {
      getSession: async () => {
        if (window.HKF) {
          HKF.setOwner(profile?.id);
          HKF.local.setItem('hk-fishing-analytics-consent', 'no');
          HKF.local.setItem('hk_fishing_weight_unit', 'jin');
          if (profile) {
            HKF.local.setItem('hkf-tutorial-seen', '1');
            HKF.local.setItem('hk-push-asked:' + profile.id, '1');
          }
        }
        return {data:{session:profile ? {user:profile} : null}};
      },
      onAuthStateChange: () => ({data:{subscription:{unsubscribe(){}}}})
    },
    rpc: async (name, args) => {
      rpcCalls.push(name);
      if (name === 'ai_training_consent_get') return {data:[{consent:false, version:'2026-12-12'}]};
      if (name === 'share_catch_get' && args.p_token === token) return {data:{
        species:'泥鯭', weight_kg:1.2, date:'2026-11-14', time:'12:00'
      }};
      return {data: name.startsWith('lb_') ? [] : null};
    },
    from: table => {
      const rows = {users:profile ? [profile] : [], catches, fishing_trips:trips};
      let tripsToRead = trips;
      const query = {
        maybeSingle: async () => ({data:table === 'users' ? profile : null}),
        then: resolve => resolve({data:table === 'fishing_trips' ? tripsToRead : rows[table] || []}),
        insert: () => { tripQueries.push('insert'); return query; }
      };
      for (const method of ['select', 'eq', 'or', 'order', 'is', 'limit', 'gte', 'in', 'range']) {
        query[method] = (...args) => {
          if (table === 'fishing_trips' && method === 'is') {
            tripQueries.push(args[0]);
            if (args[0] === 'ended_at' && args[1] === null) tripsToRead = trips.filter(trip => trip.ended_at == null);
          }
          return query;
        };
      }
      return query;
    }
  })};
}
"""


class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass


def weather_body(temperatures, *, has_wind=True, code=0):
    def station(temp):
        current = dict(time='2026-11-15T11:30', temperature_2m=temp, relative_humidity_2m=72,
                       precipitation=1 if code == 61 else 0, wind_direction_10m=45, pressure_msl=1015, cloud_cover=20)
        if code is not None:
            current['weather_code'] = code
        if has_wind:
            current['wind_speed_10m'] = 13.5
        return {'current': current, 'hourly': {'time': [f'2026-11-15T{hour:02d}:00' for hour in range(24)],
                **{key: [value] * 24 for key, value in current.items() if key != 'time'}}}
    results = [station(temp) for temp in temperatures]
    return results[0] if len(results) == 1 else results


def make_page(browser, origin, size, *, logged_in=True, path='', with_fish=True, timezone='Asia/Hong_Kong', configure=None):
    width, height = size
    page = browser.new_page(viewport={'width': width, 'height': height},
                            is_mobile=True, has_touch=True, locale='zh-HK',
                            timezone_id=timezone, service_workers='block')
    check = {'requests': [], 'weather': [], 'errors': [], 'mode': 'ok', 'weather_code': 0, 'supabase': []}
    page.on('pageerror', lambda error: check['errors'].append(str(error)))

    def route(request):
        url = urlsplit(request.request.url)
        check['requests'].append((url.hostname, url.path, request.request.resource_type))
        if f'{url.scheme}://{url.netloc}' == origin:
            return request.continue_()
        if url.hostname == 'api.open-meteo.com':
            params = parse_qs(url.query)
            lats = params['latitude'][0].split(',')
            lons = params['longitude'][0].split(',')
            check['weather'].append((lats, lons))
            if check['mode'] == 'unavailable':
                return request.fulfill(json={'error': True}, status=429)
            return request.fulfill(json=weather_body([24.2 + i / 10 for i in range(len(lats))],
                                                   has_wind=check['mode'] != 'missing-wind', code=check['weather_code']))
        if url.hostname == 'unpkg.com' and url.path in (
            '/leaflet@1.9.4/dist/leaflet.js', '/leaflet@1.9.4/dist/leaflet.css'
        ):
            return request.continue_()
        if url.hostname == 'tile.openstreetmap.org':
            if tile_dir := os.getenv('UI_P2_MAP_TILES'):
                tile = Path(tile_dir) / url.path.lstrip('/')
                if tile.is_file():
                    return request.fulfill(path=tile, content_type='image/png')
        if url.hostname and url.hostname.endswith('.supabase.co'):
            check['supabase'].append(url.path)
        return request.abort()

    page.route('**/*', route)
    page.clock.set_fixed_time(datetime.fromisoformat('2026-11-15T11:30:00+08:00'))
    fixture = {'profile': PROFILE if logged_in else None, 'catches': CATCHES if with_fish else [],
               'trips': TRIPS, 'token': TOKEN}
    page.add_init_script(f'({FIXTURE})({json.dumps(fixture)})')
    if configure:
        configure(page)
    page.goto(origin + '/index.html' + path)
    return page, check


def screenshot(page, label):
    if shots := os.getenv('UI_P2_SHOTS'):
        path = Path(shots)
        path.mkdir(parents=True, exist_ok=True)
        size = page.viewport_size
        page.screenshot(path=path / f'{label}-{size["width"]}x{size["height"]}.png',
                        animations='disabled', scale='css')


def active_view(page, name, *, version='v226'):
    view = page.locator(f'#view-{name}.active')
    expect(view).to_be_visible()
    if version == 'v226':
        expect(page.locator('#app #app-version')).to_have_count(0)
        if name == 'my' and view.locator('.my-account-bar').count():
            expect(view.locator('.my-version')).to_have_text('釣港 v226')
    else:
        expect(page.locator('#app #app-version')).to_have_text(version)
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), name
    return view


def check_home_controls(page, home):
    nav = page.locator('#bottom-nav')
    expect(nav.locator('.nav-label')).to_have_text(['首頁', '釣點', '記錄', '釣港圈', '我的'])
    expect(nav.locator('[data-view="trips"]')).to_have_count(0)
    record = nav.get_by_role('button', name='記錄魚獲')
    assert record.bounding_box()['height'] >= 56 and record.bounding_box()['width'] >= 56
    expect(record.locator('.nav-icon')).to_have_css('border-radius', '999px')
    hero = home.get_by_role('button', name=QUICK_FISHING, exact=True)
    expect(hero).to_have_attribute('type', 'button')
    expect(hero.locator('svg circle')).to_have_count(1)
    expect(hero.locator('svg path')).to_have_attribute('d', 'M16 7v8a5 5 0 0 1-10 0v-2l3 2')
    expect(hero.locator('.ui-link-chevron')).to_have_text('›')
    expect(home.locator('.ui-home-hero.ui-hero-alt .ui-quick-action')).to_have_count(1)
    expect(home.locator('.ui-home-hero')).to_have_css('background-image', re.compile('record-hero.webp'))
    assert hero.evaluate("""button => {
      const box = element => element.getBoundingClientRect();
      const image = box(button.parentElement);
      const header = box(document.getElementById('header'));
      const shortcuts = box(document.querySelector('.ui-home-shortcuts'));
      const quick = box(button);
      return header.top === image.top && header.bottom < quick.top &&
        quick.bottom <= image.bottom && image.bottom < shortcuts.top;
    }""")
    expect(home.locator('button button')).to_have_count(0)
    expect(home.locator('.ui-entry-tile')).to_have_text(HOME_SHORTCUTS)
    for button in home.locator('.ui-entry-tile, .ui-quick-action, .ui-summary-link').all():
        box = button.bounding_box()
        assert min(box['height'], box['width']) >= 44, box
    blurs = viewport_blurs(page)
    assert len(blurs) <= 8, blurs

    page.keyboard.press('Tab')
    hero.focus()
    expect(hero).to_have_css('outline-style', 'solid')
    expect(hero).to_have_css('outline-width', '3px')
    expect(hero).to_have_css('color', 'rgb(255, 255, 255)')
    hero.blur()
    lowest = measure_glass_contrast(page, '#view-home :is(.ui-quick-action, .ui-entry-tile, .ui-home-summary, .ui-home-catch)',
                                   whole_view=True)
    assert lowest[0] >= 4.5, lowest


def check_home_weather(page, home, requests):
    summary = home.locator('#home-summary')
    expect(summary).to_have_attribute('data-station', 'QUB')
    expect(summary).to_contain_text('鰂魚涌')
    expect(summary.locator('[data-reading="temp"]')).to_have_text('24.2 °C')
    expect(summary.locator('[data-reading="wind"].ui-home-wind-speed')).to_have_text('13.5 km/h')
    expect(summary.locator('.ui-home-wind-level')).to_have_text('3級和緩')
    expect(summary.locator('.ui-home-wind-badge')).to_have_css('border-top-width', '1px')
    expect(summary.locator('[data-reading="high"]')).to_have_text('23:24')
    expect(summary.locator('[data-reading="low"]')).to_have_text('明日 08:30')
    expect(summary.locator('.ui-home-tide, .ui-home-tide-trend, .ui-home-tide-chart')).to_have_count(0)
    for key, arrow in (('high', '↑'), ('low', '↓')):
        time = summary.locator(f'[data-reading="{key}"]')
        tide = summary.locator(f'[data-reading="{key}"] + .ui-home-tide-reading')
        expect(tide.locator('svg path')).to_be_visible()
        height = page.evaluate(f"tidesLib.getCurrentTide('QUB', tidesLib.now()).next{key.title()}.height")
        expect(tide).to_have_text(f'{arrow}{height:.1f}m')
        assert time.evaluate('el => el.scrollWidth <= el.clientWidth')
        assert tide.evaluate('el => el.getBoundingClientRect().right <= el.parentElement.getBoundingClientRect().right')
    expect(summary.locator('[data-weather="sun"]')).to_be_visible()
    expect(summary.locator('.ui-home-condition')).to_have_text('晴')
    assert requests == [(['22.2885'], ['114.213'])], requests
    for excluded in ('浪高', '釣況指數'):
        expect(home).not_to_contain_text(excluded)


def exercise_signed_in(browser, origin, size):
    page, check = make_page(browser, origin, size)
    home = active_view(page, 'home')
    nav = page.locator('#bottom-nav')
    expect(nav.locator('.active')).to_have_attribute('data-view', 'home')
    page.evaluate('tidesLib.ready')
    check_home_weather(page, home, check['weather'])
    assert page.evaluate("!tutorialOn() && (!window.HKF || HKF.local.getItem('hkf-tutorial-seen') === '1')")
    check_home_controls(page, home)
    cards = home.locator('.ui-home-catch')
    expect(cards.locator('strong')).to_have_text(['黑鱲', '泥鯭', '黃腳鱲'])
    expect(cards.first).to_contain_text('2.0 斤')
    expect(cards.first).to_contain_text('2026-11-15')
    expect(cards.first.locator('img')).to_be_visible()
    expect(cards.last.locator('svg')).to_be_visible()
    for private in (PRIVATE_SPOT, '私密區', '22.2851', '114.2152', '別人嘅魚', '示範魚獲'):
        expect(home).not_to_contain_text(private)
    assert page.evaluate('state.catches.some(c => !c.isMine && !c.isDemo) && geoCalls === 0')
    screenshot(page, 'home-catches')
    if os.getenv('UI_P2_SHOTS'):
        cards.last.evaluate("el => el.scrollIntoView({block:'center'})")
        screenshot(page, 'home-catches-detail')
    page.evaluate("setPrefWeightUnit('kg')")
    expect(cards.first).to_contain_text('1.21 公斤')
    cards.first.click()
    active_view(page, 'home')
    expect(page.locator('#catch-preview')).not_to_have_attribute('open', '')
    home.get_by_role('button', name='更多', exact=True).click()
    active_view(page, 'my')
    open_my_settings(page)
    expect(page.get_by_role('heading', name='設定')).to_be_focused()
    page.evaluate('history.back()')
    expect(page.locator('#name-modal')).to_be_hidden()
    my = active_view(page, 'my')
    expect(my.get_by_role('button', name='我的行程')).to_be_visible()
    expect(my.locator('.my-sub-tab')).to_have_count(4)
    screenshot(page, 'my-trips-entry')
    my.get_by_role('button', name='我的行程').click()
    history = my.locator('.my-trip-history')
    expect(my.locator('.my-sub-tab.active')).to_have_text('我的行程')
    expect(my.locator('.start-trip-btn, #trip-gps-btn, .ui-view-link')).to_have_count(0)
    expect(history.get_by_text('示範已結束行程')).to_be_visible()
    expect(my.get_by_role('heading', name='我的行程', exact=True)).to_have_count(0)
    expect(page.locator('#header-title')).to_have_text('我的魚獲')
    screenshot(page, 'trip-history')
    history.get_by_text('示範已結束行程').click()
    trips = active_view(page, 'trips')
    expect(trips.get_by_text('總時長')).to_be_visible()
    trips.get_by_role('button', name='← 返回行程列表').click()
    expect(history.get_by_text('示範已結束行程')).to_be_visible()
    page.wait_for_function('!history.state?.hkfSubview')
    history.locator('.trip-card').click()
    active_view(page, 'trips')
    page.evaluate('history.back()')
    expect(active_view(page, 'my').locator('.my-sub-tab.active')).to_have_text('我的行程')

    for count, position in enumerate(('middle', 'lower-left'), start=1):
        nav.get_by_role('button', name='首頁').click()
        hero = active_view(page, 'home').get_by_role('button', name=QUICK_FISHING, exact=True)
        box = hero.bounding_box()
        hit = {'x': box['width'] / 2, 'y': box['height'] / 2} if position == 'middle' else {'x': 20, 'y': box['height'] - 16}
        hero.click(position=hit)
        trips = active_view(page, 'trips')
        expect(trips.locator('#trip-gps-btn')).to_be_visible()
        expect(trips.locator('#trip-gps-status')).to_contain_text('已拒絕位置權限')
        expect(trips.locator('.start-trip-btn, .trip-card, .trip-empty')).to_have_count(0)
        assert page.evaluate("n => !state.activeTrip && state.tripPicking && geoCalls === n && "
                             "tripQueries.length === n && tripQueries.every(query => query === 'ended_at')", count)

    nav.get_by_role('button', name='首頁').click()
    home.get_by_role('button', name='釣港圈', exact=True).click()
    expect(active_view(page, 'community').get_by_role('button', name='動態', exact=True)).to_have_attribute('aria-pressed', 'true')
    nav.get_by_role('button', name='我的', exact=True).click()
    my = active_view(page, 'my')
    my.get_by_role('button', name='魚種圖鑑', exact=True).click()
    expect(my.locator('.my-sub-tab.active')).to_have_text('魚種圖鑑')
    screenshot(page, 'my-pokedex')
    nav.get_by_role('button', name='首頁').click()
    home.get_by_role('button', name='我的統計', exact=True).click()
    expect(active_view(page, 'my').locator('.my-sub-tab.active')).to_have_text('我的統計')
    screenshot(page, 'home-stats')
    nav.get_by_role('button', name='首頁').click()
    home.get_by_role('button', name='我的行程', exact=True).click()
    my = active_view(page, 'my')
    expect(my.locator('.start-trip-btn, #trip-gps-btn')).to_have_count(0)
    expect(my.locator('.my-trip-history').get_by_text('示範已結束行程')).to_be_visible()
    expect(my.locator('.my-sub-tab.active')).to_have_text('我的行程')
    nav.get_by_role('button', name='釣港圈', exact=True).click()
    page.locator('#view-community').get_by_role('button', name='排行榜', exact=True).click()
    active_view(page, 'leaderboard')
    screenshot(page, 'nav-leaderboard')
    nav.get_by_role('button', name='首頁').click()
    home.get_by_role('button', name='漁具店・船家').click()
    shops = active_view(page, 'shops')
    expect(shops.locator('.mer-category-photo')).to_have_count(2)
    expect(shops.get_by_role('button', name='船家', exact=True)).to_be_visible()
    shops.get_by_role('button', name='漁具店', exact=True).click()
    merchant = shops.get_by_role('link', name='免費登記做商戶')
    expect(merchant).to_have_attribute('href', 'https://m.me/61595029872121')
    expect(merchant).to_have_attribute('target', '_blank')
    expect(merchant).to_have_attribute('rel', 'noopener')
    if size == (360, 740):
        assert page.locator('#main').evaluate("""el => {
          const rect = el.getBoundingClientRect();
          const scene = getComputedStyle(el.parentElement, '::before');
          return getComputedStyle(el).backgroundImage === 'none' && scene.position === 'fixed' &&
            scene.backgroundImage.includes('merchant-bg.webp') && scene.backgroundSize.includes('cover') &&
            [150, 600].every(y => rect.top <= y && rect.bottom > y &&
              el.contains(document.elementFromPoint(5, y)));
        }""")
        with Image.open(BytesIO(page.screenshot(scale='css'))) as captured:
            ocean = captured.convert('RGB')
            samples = [ocean.getpixel((5, y)) for y in (150, 600)]
            assert samples[0] != samples[1] and all(red < green < blue for red, green, blue in samples)
    screenshot(page, 'shops')
    page.evaluate('history.back()')
    active_view(page, 'home')

    home.locator('.ui-summary-link').click(position={'x': 5, 'y': 5})
    weather = active_view(page, 'weather')
    expect(weather.get_by_role('button', name='潮汐', exact=True)).to_have_attribute('aria-pressed', 'true')
    expect(weather.locator('.tide-card[data-station="QUB"]')).to_be_visible()
    assert len(viewport_blurs(page)) <= 3
    assert weather.locator('.tide-card').evaluate_all("els => els.every(el => getComputedStyle(el).backdropFilter === 'none')")
    screenshot(page, 'weather-tide')
    weather.get_by_role('button', name='天氣', exact=True).click()
    expect(weather.locator('.weather-card')).to_have_count(12)
    expect(weather.locator('.weather-card-temp').first).to_contain_text('24.2')
    first_card = weather.locator('.weather-card').first
    expect(first_card.locator('.weather-card-wind-lvl')).to_have_text('3 級')
    expect(first_card.locator('.weather-card-wind-name')).to_have_text('和緩')
    expect(first_card.locator('.weather-card-score-val')).to_have_text('95')
    expect(first_card.locator('.weather-card-score-lbl')).to_have_text('極佳')
    assert first_card.evaluate("""card => {
      const bounds = card.getBoundingClientRect();
      const walker = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
      const overflow = [];
      while (walker.nextNode()) {
        if (!walker.currentNode.textContent.trim()) continue;
        const range = document.createRange();
        range.selectNodeContents(walker.currentNode);
        const rect = range.getBoundingClientRect();
        if (rect.width && (rect.left < bounds.left - 1 || rect.right > bounds.right + 1)) {
          overflow.push(walker.currentNode.textContent);
        }
      }
      return parseFloat(getComputedStyle(card).paddingLeft) >= 12 && !overflow.length;
    }""")
    expect(first_card.locator('.weather-card-sparkline svg')).to_have_css('overflow', 'visible')
    assert len(viewport_blurs(page)) <= 3
    assert weather.locator('.weather-card').evaluate_all("els => els.every(el => getComputedStyle(el).backdropFilter === 'none')")
    screenshot(page, 'weather-dashboard')
    open_my_settings(page)
    expect(page.get_by_role('heading', name='設定')).to_be_focused()
    page.evaluate('history.back()')
    expect(page.locator('#name-modal')).to_be_hidden()
    active_view(page, 'my')
    page.locator('#bottom-nav [data-view="home"]').click()
    active_view(page, 'home')
    home.locator('.ui-summary-link').click()
    active_view(page, 'weather')
    page.evaluate('history.back()')
    active_view(page, 'home')
    summary_link = home.locator('.ui-summary-link')
    box = summary_link.bounding_box()
    summary_link.click(position={'x': box['width'] - 5, 'y': box['height'] - 5})
    active_view(page, 'weather').get_by_role('button', name='‹ 返回').click()
    active_view(page, 'home')

    if os.getenv('UI_P2_MAP_TILES'):
        page.evaluate("""() => {
          L.Map.mergeOptions({fadeAnimation:false});
          const tileLayer = L.tileLayer;
          L.tileLayer = (_, options) => tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',
            {...options, attribution:'© OpenStreetMap contributors'});
        }""")
    nav.get_by_role('button', name='釣點', exact=True).click()
    fishing_map = active_view(page, 'map')
    expect(fishing_map.locator('.ui-seg, .tide-card, .weather-card')).to_have_count(0)
    expect(fishing_map.locator('#location-card')).to_be_visible()
    expect(fishing_map.locator('#map-canvas')).to_be_visible()
    expect(fishing_map.get_by_role('button', name='分享釣點')).to_be_visible()
    if os.getenv('UI_P2_MAP_TILES'):
        page.wait_for_function("""() => [...document.querySelectorAll('#map-canvas img.leaflet-tile-loaded')]
          .some(tile => tile.naturalWidth && getComputedStyle(tile).opacity === '1')""")
        fishing_map.locator('.leaflet-control-attribution').evaluate("""el => {
          const navTop = document.getElementById('bottom-nav').getBoundingClientRect().top;
          window.scrollBy(0, Math.max(0, el.getBoundingClientRect().bottom - navTop + 8));
        }""")
    screenshot(page, 'map')
    page.evaluate("openThreeDayTide('QUB')")
    expect(active_view(page, 'weather').locator('.tide-card[data-station="QUB"]')).to_be_in_viewport()
    page.evaluate("chooseTide()")
    expect(weather).to_contain_text('未落場？先睇潮水揀日子')
    nav.get_by_role('button', name='我的').click()
    active_view(page, 'my').get_by_role('button', name='我的行程').click()
    page.evaluate("startTripAtStation('QUB')")
    expect(active_view(page, 'trips').locator('.start-trip-btn')).to_be_visible()
    assert page.evaluate('!state.tripDetailFromMy && !!state.tripPickingSpot')
    nav.get_by_role('button', name='記錄魚獲').click()
    page.locator('#record-trip-dialog').get_by_role('button', name='取消').click()
    active_view(page, 'record')
    expect(page.locator('#toast.show')).to_be_hidden()
    screenshot(page, 'nav-record')

    page.evaluate("""() => {
      state.activeTrip = {id:'active-fixture', spot:'進行中私密釣點', startedAt:'2026-11-15T02:00:00Z'};
      renderActiveTripBanner();
    }""")
    nav.get_by_role('button', name='首頁').click()
    continue_trip = active_view(page, 'home').get_by_role('button', name='繼續行程，返回進行中行程', exact=True)
    expect(continue_trip).to_be_visible()
    banner = page.locator('#active-trip-banner')
    expect(banner).to_be_visible()
    expect(banner.locator('.atb-spot')).to_be_hidden()
    gps_before_continue = page.evaluate('geoCalls')
    continue_trip.click()
    expect(active_view(page, 'trips')).to_contain_text('行程進行中')
    expect(trips.locator('.start-trip-btn, #trip-gps-btn, .trip-card, .trip-empty')).to_have_count(0)
    assert page.evaluate('geoCalls') == gps_before_continue
    nav.get_by_role('button', name='我的').click()
    active_view(page, 'my').get_by_role('button', name='我的行程').click()
    expect(banner.get_by_role('button', name='加魚')).to_be_visible()
    page.locator('#view-my.active .my-trip-history .trip-card').first.click()
    expect(active_view(page, 'trips').locator('.trip-detail-title')).to_have_text('示範已結束行程')
    banner.get_by_role('button', name='編輯').click()
    expect(active_view(page, 'trips').locator('#trip-gps-btn')).to_be_visible()
    assert page.evaluate('!state.tripDetailFromMy && !state.tripDetailId && !!state.activeTrip')
    page.evaluate("startTutorial()")
    expect(page.locator('#view-home .ui-quick-action.tut-target')).to_be_visible()
    assert not check['errors'] and not check['supabase'], check['errors']
    page.close()


def exercise_empty_and_guest(browser, origin, size):
    page, check = make_page(browser, origin, size, with_fish=False)
    home = active_view(page, 'home')
    expect(home).to_contain_text('仲未有魚獲，撳快速釣魚開始啦')
    check_home_weather(page, home, check['weather'])
    if os.getenv('UI_P2_SHOTS'):
        home.locator('.ui-home-empty').evaluate("el => el.scrollIntoView({block:'center'})")
    screenshot(page, 'home-empty')
    page.close()

    page, check = make_page(browser, origin, size, logged_in=False)
    page.wait_for_function("rpcCalls.includes('get_announcement')")
    calls = page.evaluate('rpcCalls.length')
    page.get_by_role('button', name='唔登入，先睇潮汐同天氣 →').click()
    home = active_view(page, 'home')
    expect(home).to_contain_text('登入後就會見到你自己嘅魚獲')
    expect(home.get_by_role('button', name='登入', exact=True)).to_be_visible()
    check_home_weather(page, home, check['weather'])
    if os.getenv('UI_P2_SHOTS'):
        home.locator('.ui-home-empty').evaluate("el => el.scrollIntoView({block:'center'})")
    screenshot(page, 'home-guest')
    home.get_by_role('button', name='快速釣魚').click()
    expect(active_view(page, 'trips').locator('.guest-login-prompt')).to_be_visible()
    expect(page.locator('#trip-gps-btn')).to_have_count(0)
    assert page.evaluate('geoCalls === 0 && !state.activeTrip')
    page.locator('#bottom-nav [data-view="home"]').click()
    for label, destination in [('釣港圈', 'community'), ('我的行程', 'my'), ('我的統計', 'my')]:
        active_view(page, 'home').get_by_role('button', name=label, exact=True).click()
        expect(active_view(page, destination).locator('.guest-login-prompt')).to_be_visible()
        page.locator('#bottom-nav [data-view="home"]').click()
    active_view(page, 'home').get_by_role('button', name='漁具店・船家').click()
    shops = active_view(page, 'shops')
    shops.get_by_role('button', name='船家', exact=True).click()
    expect(shops.get_by_role('link', name='免費登記做商戶')).to_be_visible()
    shops.get_by_role('button', name='‹ 返回').click()
    shops.get_by_role('button', name='‹ 返回').click()
    active_view(page, 'home').locator('.ui-summary-link').click()
    expect(active_view(page, 'weather').locator('.tide-card')).to_have_count(12)
    page.locator('#view-weather [data-tab="weather"]').click()
    expect(page.locator('#view-weather .weather-card')).to_have_count(12)
    assert page.evaluate('rpcCalls.length') == calls, page.evaluate('rpcCalls')
    active_view(page, 'weather').get_by_role('button', name='‹ 返回').click()
    page.wait_for_function('!history.state?.hkfSubview')

    check['mode'] = 'unavailable'
    page.reload()
    page.get_by_role('button', name='唔登入，先睇潮汐同天氣 →').click()
    home = active_view(page, 'home')
    expect(home).to_contain_text('暫時未有天氣資料')
    expect(home.locator('[data-reading="temp"]')).to_have_text('—')
    expect(home.locator('[data-reading="wind"]')).to_have_text('—')
    expect(home.locator('[data-reading="high"]')).to_have_text(TIDE_TIME)
    expect(home.locator('[data-reading="low"]')).to_have_text(TIDE_TIME)
    expect(home.locator('.ui-weather-symbol')).to_have_count(0)
    check['mode'] = 'missing-wind'
    home.get_by_role('button', name='重新嘗試').click()
    expect(active_view(page, 'home').locator('[data-reading="temp"]')).to_have_text('24.2 °C')
    expect(home.locator('[data-reading="wind"]')).to_have_text('—')
    expect(home.get_by_role('button', name='重新嘗試')).to_be_hidden()
    check['mode'] = 'ok'
    page.evaluate("state.nearestStations = [{code:'TPK'}]; renderHomeView()")
    expect(home.locator('#home-summary')).to_have_attribute('data-station', 'TPK')
    expect(home.locator('#home-summary')).to_contain_text('大埔滘')
    expect(home.locator('[data-reading="wind"]')).to_have_text('13.5 km/h')
    expect(home.locator('.ui-home-wind-level')).to_have_text('3級和緩')
    assert page.evaluate('geoCalls === 0')
    assert not check['errors'] and not check['supabase']
    page.close()


def exercise_weather_icons(browser, origin, size):
    page, check = make_page(browser, origin, size)
    home = active_view(page, 'home')
    summary = home.locator('#home-summary')
    sun = summary.locator('[data-weather="sun"]')
    expect(sun).to_be_visible()
    expect(sun).to_have_attribute('aria-hidden', 'true')
    expect(sun.locator('.ui-weather-motion')).to_have_css('animation-name', 'ui-weather-rays')
    page.emulate_media(reduced_motion='reduce')
    expect(sun.locator('.ui-weather-motion')).to_have_css('animation-name', 'none')
    screenshot(page, 'home-reduced-motion')
    page.emulate_media(reduced_motion='no-preference')

    # Advance beyond the current weather cache between real mocked API responses.
    for moment, code, kind, label, motion in [
        ('12:01', 2, 'cloud', '多雲', 'ui-weather-drift'),
        ('12:32', 61, 'rain', '雨', 'ui-weather-drops'),
        ('22:00', 0, 'moon', '天晴（夜間）', None),
        ('22:31', 61, 'rain', '雨', 'ui-weather-drops'),
        ('23:02', None, None, '', None),
    ]:
        check['weather_code'] = code
        page.clock.set_fixed_time(datetime.fromisoformat(f'2026-11-15T{moment}:00+08:00'))
        page.evaluate('renderHomeView()')
        expect(summary.locator('[data-reading="temp"]')).to_have_text('24.2 °C')
        expect(summary.locator('.ui-home-condition')).to_have_text(label)
        if kind:
            expect(summary.locator(f'[data-weather="{kind}"]')).to_be_visible()
        else:
            expect(summary.locator('.ui-weather-symbol')).to_have_count(0)
        if motion:
            expect(summary.locator('.ui-weather-motion')).to_have_css('animation-name', motion)
        if moment in ('12:32', '22:00'):
            screenshot(page, 'home-rain' if kind == 'rain' else 'home-night')

    check['weather_code'] = 2
    page.clock.set_fixed_time(datetime.fromisoformat('2026-11-16T12:00:00+08:00'))
    page.evaluate('renderHomeView()')
    cloud = summary.locator('[data-weather="cloud"]')
    expect(cloud).to_be_visible()
    summary.locator('.ui-summary-link').click()
    active_view(page, 'weather')
    expect(cloud).to_be_hidden()
    expect(page.locator('#view-home .ui-weather-motion')).to_have_css('animation-name', 'none')

    check['mode'] = 'unavailable'
    page.clock.set_fixed_time(datetime.fromisoformat('2026-11-16T12:31:00+08:00'))
    page.locator('#bottom-nav [data-view="home"]').click()
    expect(summary.locator('[role="status"]')).to_have_text('未能更新天氣，顯示上次讀數')
    expect(summary.locator('[data-reading="temp"]')).to_have_text('24.2 °C')
    expect(summary.locator('.ui-weather-symbol')).to_have_count(0)
    expect(summary.get_by_role('button', name='重新嘗試')).to_be_visible()
    assert not check['errors'] and not check['supabase']
    page.close()


def exercise_tide_clock_and_legacy_curve(browser, origin):
    page, check = make_page(browser, origin, (360, 740), timezone='UTC')
    summary = active_view(page, 'home').locator('#home-summary')
    page.evaluate('tidesLib.ready')
    expect(summary.locator('[data-reading="high"]')).to_have_text('23:24')
    expect(summary.locator('[data-reading="low"]')).to_have_text('明日 08:30')
    page.close()

    page, check = make_page(browser, origin, (360, 740))
    # Captured from bea9cb7 with unchanged popup dimensions and without optional arguments.
    baseline = '1677dcfc109c7c495029b48c7b88ae2b19fb3c5254473a79b68d64666c9c7125'
    svg = page.evaluate("""() => {
      const start = Date.parse('2026-11-15T00:00:00+08:00');
      const points = [0.64, 1.46, 1.33, 2.53].map((height, i) => ({ms:start+i*3600000, height}));
      return tidesLib.curveSvg(points, 240, 60);
    }""")
    assert sha256(svg.encode()).hexdigest() == baseline
    assert not check['errors'] and not check['supabase']
    page.close()


def exercise_entry_urls(browser, origin, size):
    page, check = make_page(browser, origin, size, logged_in=False, path='#styleguide')
    group = page.locator('#ui-styleguide .ui-p2-specimens').first
    expect(group.get_by_role('button', name='快速釣魚')).to_be_visible()
    expect(group.locator('.ui-entry-tile')).to_have_text(HOME_SHORTCUTS)
    expect(group.locator('.ui-weather-symbol')).to_have_count(4)
    view_link = group.locator('[data-component="view-link"]')
    expect(view_link).to_have_accessible_name('我的行程')
    expect(view_link).to_be_visible()
    expect(group.get_by_role('button', name='記錄魚獲')).to_be_visible()
    group.evaluate("el => el.scrollIntoView({block:'start'})")
    screenshot(page, 'styleguide')
    assert all(host == '127.0.0.1' and kind not in {'fetch', 'xhr'} for host, _, kind in check['requests'])
    assert not check['errors']
    page.close()

    page, check = make_page(browser, origin, size, logged_in=False, path='?c=' + TOKEN)
    share = page.locator('#import-modal')
    expect(share).to_be_visible()
    expect(share).to_contain_text('泥鯭')
    share.get_by_role('button', name='先睇潮汐同天氣').click()
    expect(active_view(page, 'weather').locator('.tide-card[data-station="QUB"]')).to_be_visible()
    assert not check['errors'] and not check['supabase']
    page.close()

    page, check = make_page(browser, origin, size, logged_in=False, path='?type=recovery')
    expect(page.locator('#login-screen')).to_contain_text('設定新密碼')
    expect(page.locator('#main')).to_be_hidden()
    assert not check['errors'] and not check['supabase']
    page.close()


if __name__ == '__main__':
    with ThreadingHTTPServer(('127.0.0.1', 0), partial(QuietHandler, directory=os.getenv('APPV218_ROOT', str(ROOT)))) as server, sync_playwright() as p:
        Thread(target=server.serve_forever, daemon=True).start()
        origin = f'http://127.0.0.1:{server.server_port}'
        browser = p.chromium.launch()
        assert "const CACHE = 'hk-fishing-v226'" in (ROOT / 'sw.js').read_text()
        for size in ((390, 844), (360, 740)):
            exercise_signed_in(browser, origin, size)
            exercise_empty_and_guest(browser, origin, size)
            exercise_weather_icons(browser, origin, size)
            exercise_entry_urls(browser, origin, size)
            print(f'PASS {size[0]}×{size[1]}: home, guest, trips, map, weather, history, privacy and entry URLs')
        exercise_tide_clock_and_legacy_curve(browser, origin)
        print('PASS HK tide times outside Hong Kong timezone and unchanged legacy curve SVG')
        browser.close()
