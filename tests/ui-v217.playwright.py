"""Offline v217 flows and screenshots. V217_APP_ROOT can serve output from ios:sync."""
from functools import partial
from http.server import ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import runpy
from threading import Thread

from playwright.sync_api import expect, sync_playwright

from ui_glass import measure_glass_contrast

ROOT = Path(__file__).resolve().parents[1]
APP_ROOT = Path(os.getenv('V217_APP_ROOT') or os.getenv('APPV218_ROOT', str(ROOT)))
MANIFEST = APP_ROOT / 'hkf-env.json'
IOS = json.loads(MANIFEST.read_text()) if MANIFEST.is_file() else None
P2 = runpy.run_path(str(Path(__file__).with_name('ui-p2.playwright.py')))
active_view = P2['active_view']


def configure_ios(page):
    if IOS is None:
        return
    native = """window.Capacitor = {isNativePlatform: () => true, getPlatform: () => 'ios',
        Plugins: {App: {addListener() {}}}};"""
    prefix = f'hkf:v2:{IOS["env"]}:{IOS["ref"]}:'
    values = {
        prefix + P2['PROFILE']['id'] + ':hkf-tutorial-seen': '1',
        prefix + 'device:hk-fishing-analytics-consent': 'no',
    }
    page.add_init_script(native + f'for (const [key,value] of Object.entries({json.dumps(values)})) localStorage.setItem(key,value);')
    cdp = page.context.new_cdp_session(page)
    cdp.send('Emulation.setSafeAreaInsetsOverride', {'insets': {'top': 47, 'right': 0, 'bottom': 34, 'left': 0}})


def screenshot(page, label):
    if not (shots := os.getenv('V217_SHOTS')):
        return
    path = Path(shots)
    path.mkdir(parents=True, exist_ok=True)
    size = page.viewport_size
    page.screenshot(path=path / f'{label}-{size["width"]}x{size["height"]}.png',
                    animations='disabled', scale='css')


def capture_page_top(page, label, last_control=None):
    page.evaluate("window.scrollTo({top:0, behavior:'instant'})")
    if last_control:
        last_control.evaluate("""el => window.scrollBy(0, Math.max(0,
          el.getBoundingClientRect().bottom - document.getElementById('bottom-nav').getBoundingClientRect().top + 6))""")
    screenshot(page, label)


def check_picker(page, geo_calls):
    trips = active_view(page, 'trips')
    expect(trips.get_by_role('heading', name='GPS 自動識別這次行程')).to_be_visible()
    expect(trips.locator('.start-trip-btn, .trip-card, .trip-empty')).to_have_count(0)
    expect(trips.locator('.trip-today time')).to_have_text('11:30 2026年11月15日（香港）')
    moon = page.evaluate("Astro.getMoonPhase(new Date())")
    expect(trips.locator('.trip-today-moon')).to_have_text(f'{moon["emoji"]} {moon["name"]}')
    expect(trips.locator('#trip-gps-status')).to_contain_text('自動匹配：示範釣點')
    expect(trips.locator('button[onclick="confirmStartTrip();"]')).to_be_enabled()
    geometry = trips.evaluate("""view => {
      const box = selector => view.querySelector(selector).getBoundingClientRect();
      const gps = box('#trip-gps-btn'), status = box('#trip-gps-status');
      const today = box('.trip-today time'), moon = box('.trip-today-moon');
      const matches = view.querySelector('.gps-detect-status');
      const statusElement = matches.parentElement;
      const lines = node => {
        const range = document.createRange();
        range.selectNodeContents(node);
        return new Set([...range.getClientRects()].map(rect => Math.round(rect.top))).size;
      };
      return {
        stacked: gps.bottom <= status.top && status.width > gps.width && statusElement.scrollWidth === statusElement.clientWidth,
        lines: [lines(matches.parentElement.firstChild), lines(matches)],
        inTimeControl: moon.top >= box('.trip-today').top && moon.bottom <= box('.trip-today').bottom,
        scroll: [window.scrollY, document.getElementById('main').scrollTop],
        navTop: document.getElementById('bottom-nav').getBoundingClientRect().top,
        buttons: [...view.querySelectorAll('.trip-picker-actions button')].map(btn => {
          const rect = btn.getBoundingClientRect();
          return {top: rect.top, bottom: rect.bottom, height: rect.height, width: rect.width};
        })
      };
    }""")
    assert geometry['stacked'] and geometry['lines'] == [1, 1] and geometry['inTimeControl'], geometry
    assert geometry['scroll'] == [0, 0] and len(geometry['buttons']) == 2, geometry
    for button in geometry['buttons']:
        assert button['height'] >= 52 and button['width'] >= 44, geometry
        if not IOS or IOS['env'] == 'prod' or page.viewport_size['width'] == 390:
            assert 0 <= button['top'] < button['bottom'] <= geometry['navTop'], geometry
    if IOS and IOS['env'] == 'test' and page.viewport_size['width'] == 360:
        print(f"360×740 Test banner: CTA bottom {max(b['bottom'] for b in geometry['buttons']):.1f}px, dock top {geometry['navTop']:.1f}px")

    assert page.evaluate("n => geoCalls === n && state.activeTrip == null && !tripQueries.includes('insert')", geo_calls)
    return trips


def check_record(page):
    record = active_view(page, 'record')
    expect(record.locator('.record-hero, .sp-pin-toggle, #astro-info')).to_have_count(0)
    expect(record.locator('#species-pin-help')).to_have_text('長按可收藏')
    date, time = record.locator('#catch-date'), record.locator('#catch-time')
    label = record.locator('.catch-datetime summary')
    expect(label).to_contain_text('2026年11月15日 11:30')
    for field, value in ((date, '2026-11-15'), (time, '11:30')):
        expect(field).to_be_hidden()
        expect(field).to_have_value(value)
    expect(date).to_have_attribute('max', '2026-11-15')
    capture_page_top(page, 'record')
    record.locator('.catch-defaults > summary').click()
    label.click()
    for field in (date, time):
        expect(field).to_be_visible()
        expect(field).to_have_css('font-size', '16px')
        expect(field).to_have_css('background-color', 'rgb(243, 249, 252)')
        assert field.bounding_box()['height'] >= 44
    date.fill('2026-11-14')
    time.fill('09:15')
    expect(label).to_contain_text('2026年11月14日 09:15')
    expect(label.locator('time')).to_have_attribute('datetime', '2026-11-14T09:15')
    label.click()
    expect(date).to_be_hidden()
    expect(time).to_be_hidden()
    label.evaluate("el => el.scrollIntoView({block:'center', behavior:'instant'})")
    screenshot(page, 'record-datetime')

    cards = record.locator('.sp-card')
    card = cards.first
    name = card.get_attribute('data-species')
    card = record.locator(f'.sp-card[data-species="{name}"]').first
    card.scroll_into_view_if_needed()
    box = card.bounding_box()
    touch = {'x': box['x'] + box['width'] / 2, 'y': box['y'] + box['height'] / 2}
    cdp = page.context.new_cdp_session(page)
    cdp.send('Input.dispatchTouchEvent', {'type': 'touchStart', 'touchPoints': [touch]})
    page.wait_for_timeout(550)
    cdp.send('Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []})
    cdp.detach()
    expect(card).to_have_class(re.compile(r'\bpinned\b'))
    expect(card.get_by_role('img', name='已收藏')).to_be_visible()
    assert page.evaluate('fish => state.selectedSpecies === null && state.pinnedSpecies.includes(fish)', name)

    card.click(button='right')
    expect(card).not_to_have_class(re.compile(r'\bpinned\b'))
    assert page.evaluate('fish => state.selectedSpecies === null && !state.pinnedSpecies.includes(fish)', name)
    card.focus()
    card.press('Shift+F10')
    expect(card).to_be_focused()
    expect(card).to_have_class(re.compile(r'\bpinned\b'))
    assert page.evaluate('state.selectedSpecies === null')
    card.press('Space')
    expect(cards).to_have_count(1)
    assert page.evaluate('fish => FISH_SPECIES[state.selectedSpecies].name === fish', name)
    record.get_by_role('button', name='更改魚種').click()
    card.tap()
    expect(cards).to_have_count(1)
    assert page.evaluate('fish => FISH_SPECIES[state.selectedSpecies].name === fish', name)

    record.locator('.catch-weight-later > summary').click()
    record.locator('#catch-weight').fill('1')
    record.locator('#catch-spot').select_option('秘點')
    page.evaluate("""() => {
        setAnalyticsConsent(true);
        dbAddCatchWithRetry = async item => { window.fixtureSavedCatch = item; return null; };
    }""")
    record.get_by_role('button', name='送出魚獲記錄').click()
    page.wait_for_function('window.fixtureSavedCatch')
    assert page.evaluate("""() => {
        const item = fixtureSavedCatch;
        return item.date === '2026-11-14' && item.time === '09:15' &&
          item.stats?.moon?.phaseName === Astro.getMoonPhase(new Date('2026-11-14T09:15:00+08:00')).name;
    }""")


def check_hero(page, home, size):
    hero = home.locator('.ui-home-hero')
    header = page.locator('#header')
    expect(header).to_have_text('')
    expect(header.locator('.header-settings')).to_have_count(0)
    quick = hero.get_by_role('button', name=P2['QUICK_FISHING'], exact=True)
    expect(quick.locator('.ui-quick-action-icon')).to_have_css('border-inline-end-width', '1px')
    expect(hero).to_have_css('background-image', re.compile('record-hero.webp'))
    for property_name, value in (
        ('position', 'absolute'), ('background-color', 'rgba(0, 0, 0, 0)'), ('background-image', 'none'),
        ('backdrop-filter', 'none'), ('border-bottom-width', '0px'),
    ):
        expect(header).to_have_css(property_name, value)
    hero_box, header_box, quick_box = (loc.bounding_box() for loc in (hero, header, quick))
    assert hero_box['y'] == header_box['y']
    if size[0] == 390:
        assert 300 <= hero_box['height'] <= 340, hero_box
    assert header_box['y'] + header_box['height'] <= quick_box['y']
    assert quick_box['y'] + quick_box['height'] <= hero_box['y'] + hero_box['height']
    if IOS:
        assert page.evaluate('authLib.isNativeIOS()')
        banner = page.locator('#hkf-test-banner')
        expect(banner).to_have_count(int(IOS['env'] == 'test'))
        if IOS['env'] == 'test':
            box = banner.bounding_box()
            assert box['y'] + box['height'] <= header_box['y']
        else:
            assert header_box['y'] == 0
        assert header.evaluate("el => parseFloat(getComputedStyle(el).paddingTop)") >= (12 if IOS['env'] == 'test' else 47)
    else:
        assert header_box['y'] == 0

    ratio = measure_glass_contrast(page, '#header-title, .my-account-bar, .my-version, #view-home .ui-quick-action')
    assert ratio[0] >= 4.5, ratio


def exercise(browser, origin, size):
    page, check = P2['make_page'](browser, origin, size, configure=configure_ios)
    page.emulate_media(reduced_motion='reduce')
    home = active_view(page, 'home')
    page.evaluate('tidesLib.ready')
    P2['check_home_weather'](page, home, check['weather'])
    check_hero(page, home, size)
    if not IOS:
        P2['check_home_controls'](page, home)
    assert page.evaluate("""() => {
        const curve = tidesLib.curveSvg;
        try {
            let calls = 0;
            tidesLib.curveSvg = () => { ++calls; return ''; };
            updateHomeTides();
            return calls === 0;
        } finally { tidesLib.curveSvg = curve; }
    }""")
    summary = home.locator('#home-summary')
    assert summary.evaluate("""el => el.getBoundingClientRect().bottom <
      document.getElementById('bottom-nav').getBoundingClientRect().top""")
    capture_page_top(page, 'home')

    summary.get_by_role('button', name=re.compile('今日天氣潮汐')).click()
    weather = active_view(page, 'weather')
    expect(weather.locator('.tide-explorer').first.locator('svg')).to_be_visible()
    capture_page_top(page, 'tide-page')
    nav = page.locator('#bottom-nav')
    nav.locator('[data-view=home]').click()
    home.get_by_role('button', name='我的行程', exact=True).click()
    trips = active_view(page, 'my').locator('.my-trip-history')
    expect(trips.get_by_text('示範已結束行程')).to_be_visible()
    expect(trips.locator('.start-trip-btn, #trip-gps-btn')).to_have_count(0)
    capture_page_top(page, 'trip-history')

    nav.locator('[data-view=home]').click()
    page.evaluate("""() => {
        window.fixtureOpenTripLookup = dbFindOpenTrip;
        dbFindOpenTrip = async () => { throw new Error('offline lookup fixture'); };
    }""")
    home.get_by_role('button', name='快速釣魚').click()
    expect(page.locator('#toast')).to_contain_text('暫時無法確認有冇未結束嘅行程')
    expect(page.locator('#toast.show')).to_be_hidden()
    expect(home).to_be_visible()
    expect(page.locator('#trip-gps-btn')).to_have_count(0)
    assert page.evaluate('geoCalls === 0 && !state.activeTrip')
    page.evaluate("""() => {
        dbFindOpenTrip = fixtureOpenTripLookup;
        navigator.geolocation.getCurrentPosition = ok => {
          ++window.geoCalls;
          ok({coords: {latitude: 22.3, longitude: 114.2, accuracy: 25}});
        };
        autoDetectSpot = async () => ({type:'local', spot:'示範釣點', distance:10});
    }""")
    home.get_by_role('button', name='快速釣魚').click()
    trips = check_picker(page, 1)
    result = measure_glass_contrast(
        page, '#view-trips :is(.trip-today, .gps-detect-status)', whole_view=True)
    assert result[0] >= 4.5, result
    capture_page_top(page, 'trip-gps')
    trips.get_by_role('button', name='取消').click()
    active_view(page, 'home')
    expect(trips.locator('.start-trip-btn')).to_have_count(0)
    page.evaluate('goToTripsHome()')
    expect(trips.locator('.start-trip-btn')).to_be_visible()
    expect(trips.locator('.trip-card, .trip-empty')).to_have_count(0)

    nav.locator('[data-view=record]').click()
    dialog = page.locator('#record-trip-dialog')
    expect(dialog).to_be_visible()
    dialog.get_by_role('button', name='開啟行程').click()
    expect(dialog).to_be_hidden()
    check_picker(page, 2)
    nav.locator('[data-view=record]').click()
    dialog.get_by_role('button', name='取消').click()
    check_record(page)
    page.evaluate("""() => {
        dbFindOpenTrip = async () => ({trip:{id:'open-fixture', startedAt:new Date().toISOString()}});
    }""")
    nav.locator('[data-view=home]').click()
    home.get_by_role('button', name='快速釣魚').click()
    expect(active_view(page, 'trips')).to_contain_text('行程進行中')
    expect(trips.locator('.start-trip-btn, #trip-gps-btn, .trip-card')).to_have_count(0)
    expect(page.locator('#toast')).to_contain_text('你有一個未結束嘅行程')
    assert page.evaluate("geoCalls === 2 && state.activeTrip.id === 'open-fixture' && !tripQueries.includes('insert')")
    assert not check['errors'] and not check['supabase'], check
    page.close()

    page, check = P2['make_page'](browser, origin, size, logged_in=False, configure=configure_ios)
    page.get_by_role('button', name='唔登入，先睇潮汐同天氣 →').click()
    home = active_view(page, 'home')
    page.emulate_media(reduced_motion='reduce')
    check_hero(page, home, size)
    capture_page_top(page, 'guest-home')
    home.get_by_role('button', name='快速釣魚').click()
    expect(active_view(page, 'trips').locator('.guest-login-prompt')).to_be_visible()
    assert page.evaluate('geoCalls === 0 && !state.activeTrip')
    capture_page_top(page, 'guest-quick-fishing')
    assert not check['errors'] and not check['supabase'], check
    page.close()


if __name__ == '__main__':
    handler = partial(P2['QuietHandler'], directory=APP_ROOT)
    with ThreadingHTTPServer(('127.0.0.1', 0), handler) as server, sync_playwright() as p:
        Thread(target=server.serve_forever, daemon=True).start()
        origin = f'http://127.0.0.1:{server.server_port}'
        browser = p.chromium.launch()
        for size in ((390, 844), (360, 740)):
            exercise(browser, origin, size)
            print(f'PASS {size[0]}×{size[1]}: v217 quick GPS, record time and moon stats, species gestures, history and guest')
        browser.close()
