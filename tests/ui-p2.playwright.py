"""Phase 2 mobile UI, with local tides and mocked account and weather data."""
from datetime import datetime
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
from threading import Thread
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[1]
PROFILE = {'id': 'ui-p2-fixture', 'display_name': '示範釣友'}
TOKEN = 'DemoFish0001'
PRIVATE_SPOT = '只限自己嘅釣點'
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
      getSession: async () => ({data:{session:profile ? {user:profile} : null}}),
      onAuthStateChange: () => ({data:{subscription:{unsubscribe(){}}}})
    },
    rpc: async (name, args) => {
      rpcCalls.push(name);
      if (name === 'share_catch_get' && args.p_token === token) return {data:{
        species:'泥鯭', weight_kg:1.2, date:'2026-11-14', time:'12:00'
      }};
      return {data: name.startsWith('lb_') ? [] : null};
    },
    from: table => {
      const rows = {users:profile ? [profile] : [], catches, fishing_trips:trips};
      const query = {
        maybeSingle: async () => ({data:table === 'users' ? profile : null}),
        then: resolve => resolve({data:rows[table] || []}),
        insert: () => { tripQueries.push('insert'); return query; }
      };
      for (const method of ['select', 'eq', 'or', 'order', 'is', 'limit', 'gte', 'in']) {
        query[method] = (...args) => {
          if (table === 'fishing_trips' && method === 'is') tripQueries.push(args[0]);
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


def weather_body(temperatures, *, has_wind=True):
    def station(temp):
        current = dict(time='2026-11-15T11:30', temperature_2m=temp, relative_humidity_2m=72,
                       precipitation=0, weather_code=1, wind_direction_10m=45, pressure_msl=1015, cloud_cover=20)
        if has_wind:
            current['wind_speed_10m'] = 13.5
        return {'current': current, 'hourly': {'time': [f'2026-11-15T{hour:02d}:00' for hour in range(24)],
                **{key: [value] * 24 for key, value in current.items() if key != 'time'}}}
    results = [station(temp) for temp in temperatures]
    return results[0] if len(results) == 1 else results


def make_page(browser, origin, size, *, logged_in=True, path='', with_fish=True):
    width, height = size
    page = browser.new_page(viewport={'width': width, 'height': height},
                            is_mobile=True, has_touch=True, locale='zh-HK',
                            timezone_id='Asia/Hong_Kong', service_workers='block')
    check = {'requests': [], 'weather': [], 'errors': [], 'mode': 'ok', 'supabase': []}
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
                                                   has_wind=check['mode'] != 'missing-wind'))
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
    page.goto(origin + '/index.html' + path)
    return page, check


def screenshot(page, label):
    if shots := os.getenv('UI_P2_SHOTS'):
        path = Path(shots)
        path.mkdir(parents=True, exist_ok=True)
        size = page.viewport_size
        page.screenshot(path=path / f'{label}-{size["width"]}x{size["height"]}.png',
                        animations='disabled', scale='css')


def active_view(page, name):
    view = page.locator(f'#view-{name}.active')
    expect(view).to_be_visible()
    expect(page.locator('#app #app-version')).to_have_text('v215')
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), name
    return view


def visible_blurs(page):
    return page.evaluate("""() => [...document.querySelectorAll('body *')].filter(el => {
      const style = getComputedStyle(el);
      const filter = style.backdropFilter || style.webkitBackdropFilter;
      return el.getClientRects().length && style.visibility === 'visible' && filter && filter !== 'none';
    }).length""")


def check_home_controls(page, home):
    nav = page.locator('#bottom-nav')
    expect(nav.locator('.nav-label')).to_have_text(['首頁', '釣點', '記錄', '排行', '我的'])
    expect(nav.locator('[data-view="trips"]')).to_have_count(0)
    record = nav.get_by_role('button', name='記錄魚獲')
    assert record.bounding_box()['height'] >= 56 and record.bounding_box()['width'] >= 56
    expect(record.locator('.nav-icon')).to_have_css('border-radius', '999px')
    for button in home.locator('.ui-entry-tile, .ui-quick-action').all():
        box = button.bounding_box()
        assert min(box['height'], box['width']) >= 44, box
    assert visible_blurs(page) <= 3
    # Check both bounds for the background underneath translucent cards.
    ratios = home.locator('.ui-quick-action, .ui-entry-tile, .ui-home-summary, .ui-home-catch').evaluate_all(r"""
      cards => cards.map(card => {
        const style = getComputedStyle(card);
        const rgb = value => (value.match(/[\d.]+/g) || []).map(Number);
        const luma = values => values.slice(0, 3).map(v => {
          const s = v / 255;
          return s <= .04045 ? s / 12.92 : ((s + .055) / 1.055) ** 2.4;
        }).reduce((total, v, i) => total + v * [.2126,.7152,.0722][i], 0);
        const fill = rgb(style.backgroundColor);
        const alpha = fill[3] ?? 1;
        const fg = luma(rgb(style.color));
        return Math.min(...[0, 255].map(bound => {
          const bg = luma(fill.slice(0, 3).map(c => c * alpha + bound * (1 - alpha)));
          return (Math.max(fg, bg) + .05) / (Math.min(fg, bg) + .05);
        }));
      })
    """)
    assert min(ratios) >= 4.5, ratios


def check_home_weather(home, requests):
    summary = home.locator('#home-summary')
    expect(summary).to_have_attribute('data-station', 'QUB')
    expect(summary).to_contain_text('鰂魚涌')
    expect(summary.locator('[data-reading="temp"]')).to_have_text('24.2 °C')
    expect(summary.locator('[data-reading="wind"]')).to_have_text('13.5 km/h')
    for tide in ('high', 'low'):
        expect(summary.locator(f'[data-reading="{tide}"]')).to_have_text(re.compile(r'^\d{2}:\d{2}$'))
    assert requests == [(['22.2885'], ['114.213'])], requests
    for excluded in ('浪高', '釣況指數'):
        expect(home).not_to_contain_text(excluded)


def exercise_signed_in(browser, origin, size):
    page, check = make_page(browser, origin, size)
    home = active_view(page, 'home')
    nav = page.locator('#bottom-nav')
    expect(nav.locator('.active')).to_have_attribute('data-view', 'home')
    check_home_weather(home, check['weather'])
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
    active_view(page, 'my')
    page.locator('.header-settings').click()
    expect(page.get_by_role('heading', name='設定')).to_be_focused()
    page.evaluate('history.back()')
    expect(page.locator('#name-modal')).to_be_hidden()
    my = active_view(page, 'my')
    expect(my.get_by_role('button', name='我的行程')).to_be_visible()
    expect(my.locator('.my-sub-tab')).to_have_count(3)
    screenshot(page, 'my-trips-entry')
    my.get_by_role('button', name='我的行程').click()
    trips = active_view(page, 'trips')
    expect(trips.locator('.start-trip-btn, #trip-gps-btn')).to_have_count(0)
    expect(trips.get_by_text('示範已結束行程')).to_be_visible()
    screenshot(page, 'trip-history')
    trips.get_by_text('示範已結束行程').click()
    expect(trips.get_by_text('總時長')).to_be_visible()
    trips.get_by_role('button', name='← 返回行程列表').click()
    expect(trips.locator('.start-trip-btn')).to_have_count(0)
    trips.get_by_role('button', name='‹ 返回').click()
    active_view(page, 'my')
    page.wait_for_function('!history.state?.hkfSubview')
    my.get_by_role('button', name='我的行程').click()
    page.evaluate('history.back()')
    active_view(page, 'my')

    nav.get_by_role('button', name='首頁').click()
    active_view(page, 'home').get_by_role('button', name='快速釣魚').click()
    trips = active_view(page, 'trips')
    expect(trips.locator('.start-trip-btn')).to_be_visible()
    expect(trips.locator('#trip-gps-btn')).to_have_count(0)
    assert page.evaluate('!state.activeTrip && !state.tripPicking && geoCalls === 0 && tripQueries.length === 0')

    nav.get_by_role('button', name='首頁').click()
    home.get_by_role('button', name='排行榜').click()
    active_view(page, 'leaderboard')
    screenshot(page, 'nav-leaderboard')
    nav.get_by_role('button', name='首頁').click()
    home.get_by_role('button', name='漁具店・船家').click()
    shops = active_view(page, 'shops')
    expect(shops).to_contain_text('即將推出：漁具店同出海船家目錄')
    merchant = shops.get_by_role('link', name='商戶登記')
    expect(merchant).to_have_attribute('href', 'https://m.me/61595029872121')
    expect(merchant).to_have_attribute('target', '_blank')
    expect(merchant).to_have_attribute('rel', 'noopener')
    expect(shops.locator('ul, ol, img')).to_have_count(0)
    screenshot(page, 'shops')
    page.evaluate('history.back()')
    active_view(page, 'home')

    home.get_by_role('button', name='天氣潮汐', exact=True).click()
    weather = active_view(page, 'weather')
    expect(weather.get_by_role('button', name='潮汐')).to_have_attribute('aria-pressed', 'true')
    expect(weather.locator('.tide-card[data-station="QUB"]')).to_be_visible()
    assert visible_blurs(page) <= 3
    screenshot(page, 'weather-tide')
    weather.get_by_role('button', name='天氣', exact=True).click()
    expect(weather.locator('.weather-card')).to_have_count(12)
    expect(weather.locator('.weather-card-temp').first).to_contain_text('24.2')
    assert visible_blurs(page) <= 3
    screenshot(page, 'weather-dashboard')
    page.locator('.header-settings').click()
    expect(page.get_by_role('heading', name='設定')).to_be_focused()
    page.evaluate('history.back()')
    expect(page.locator('#name-modal')).to_be_hidden()
    active_view(page, 'weather')
    page.evaluate('history.back()')
    active_view(page, 'home')
    home.locator('.ui-summary-link').click()
    active_view(page, 'weather').get_by_role('button', name='‹ 返回').click()
    active_view(page, 'home')

    if os.getenv('UI_P2_MAP_TILES'):
        page.evaluate("""() => {
          L.Map.mergeOptions({fadeAnimation:false});
          const tileLayer = L.tileLayer;
          L.tileLayer = (_, options) => tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',
            {...options, attribution:'© OpenStreetMap contributors'});
        }""")
    home.get_by_role('button', name='釣點地圖').click()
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
    assert page.evaluate('!state.tripsHistoryOnly && !!state.tripPickingSpot')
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
    expect(active_view(page, 'home').get_by_role('button', name='繼續行程')).to_be_visible()
    banner = page.locator('#active-trip-banner')
    expect(banner).to_be_visible()
    expect(banner.locator('.atb-spot')).to_be_hidden()
    nav.get_by_role('button', name='我的').click()
    active_view(page, 'my').get_by_role('button', name='我的行程').click()
    expect(banner.get_by_role('button', name='加魚')).to_be_visible()
    banner.get_by_role('button', name='編輯').click()
    expect(active_view(page, 'trips').locator('#trip-gps-btn')).to_be_visible()
    assert page.evaluate('!state.tripsHistoryOnly && !!state.activeTrip')
    page.evaluate("startTutorial()")
    expect(page.locator('#view-trips .start-trip-btn.tut-target')).to_be_visible()
    assert not check['errors'] and not check['supabase'], check['errors']
    page.close()


def exercise_empty_and_guest(browser, origin, size):
    page, check = make_page(browser, origin, size, with_fish=False)
    home = active_view(page, 'home')
    expect(home).to_contain_text('仲未有魚獲，撳快速釣魚開始啦')
    check_home_weather(home, check['weather'])
    screenshot(page, 'home-empty')
    page.close()

    page, check = make_page(browser, origin, size, logged_in=False)
    page.wait_for_function("rpcCalls.includes('get_announcement')")
    calls = page.evaluate('rpcCalls.length')
    page.get_by_role('button', name='唔登入，先睇潮汐同天氣 →').click()
    home = active_view(page, 'home')
    expect(home).to_contain_text('登入後就會見到你自己嘅魚獲')
    expect(home.get_by_role('button', name='登入', exact=True)).to_be_visible()
    check_home_weather(home, check['weather'])
    screenshot(page, 'home-guest')
    home.get_by_role('button', name='快速釣魚').click()
    expect(active_view(page, 'trips').locator('.guest-login-prompt')).to_be_visible()
    page.locator('#bottom-nav [data-view="home"]').click()
    active_view(page, 'home').get_by_role('button', name='漁具店・船家').click()
    expect(active_view(page, 'shops').get_by_role('link', name='商戶登記')).to_be_visible()
    active_view(page, 'shops').get_by_role('button', name='‹ 返回').click()
    active_view(page, 'home').get_by_role('button', name='天氣潮汐', exact=True).click()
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
    expect(home.locator('[data-reading="high"]')).to_have_text(re.compile(r'^\d{2}:\d{2}$'))
    expect(home.locator('[data-reading="low"]')).to_have_text(re.compile(r'^\d{2}:\d{2}$'))
    check['mode'] = 'missing-wind'
    home.get_by_role('button', name='重新嘗試').click()
    expect(home.locator('[data-reading="temp"]')).to_have_text('24.2 °C')
    expect(home.locator('[data-reading="wind"]')).to_have_text('—')
    expect(home.get_by_role('button', name='重新嘗試')).to_be_hidden()
    check['mode'] = 'ok'
    page.evaluate("state.nearestStations = [{code:'TPK'}]; renderHomeView()")
    expect(home.locator('#home-summary')).to_have_attribute('data-station', 'TPK')
    expect(home.locator('#home-summary')).to_contain_text('大埔滘')
    expect(home.locator('[data-reading="wind"]')).to_have_text('13.5 km/h')
    assert page.evaluate('geoCalls === 0')
    assert not check['errors'] and not check['supabase']
    page.close()


def exercise_entry_urls(browser, origin, size):
    page, check = make_page(browser, origin, size, logged_in=False, path='#styleguide')
    group = page.locator('#ui-styleguide .ui-p2-specimens').first
    expect(group.get_by_role('button', name='快速釣魚')).to_be_visible()
    expect(group.get_by_role('button', name='釣點地圖')).to_be_visible()
    expect(group.get_by_role('button', name='我的行程')).to_be_visible()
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


with ThreadingHTTPServer(('127.0.0.1', 0), partial(QuietHandler, directory=ROOT)) as server, sync_playwright() as p:
    Thread(target=server.serve_forever, daemon=True).start()
    origin = f'http://127.0.0.1:{server.server_port}'
    browser = p.chromium.launch()
    assert "const CACHE = 'hk-fishing-v215'" in (ROOT / 'sw.js').read_text()
    for size in ((390, 844), (360, 740)):
        exercise_signed_in(browser, origin, size)
        exercise_empty_and_guest(browser, origin, size)
        exercise_entry_urls(browser, origin, size)
        print(f'PASS {size[0]}×{size[1]}: home, guest, trips, map, weather, history, privacy and entry URLs')
    browser.close()
