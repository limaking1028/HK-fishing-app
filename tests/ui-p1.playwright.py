"""Phase 1 offline UI regression. Set UI_P1_SHOTS to capture the review set."""
from datetime import datetime
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import os
from pathlib import Path
import re
from threading import Thread
from urllib.parse import unquote, urlsplit

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
MOBILE = {'width': 390, 'height': 844}
MOCK_SUPABASE = """
window.supabase = {createClient: () => ({
  auth: {getSession: async () => ({data:{session:null}}),
    onAuthStateChange: () => ({data:{subscription:{unsubscribe(){}}}})},
  rpc: async () => ({data:null})
})};
"""
COMPONENTS = {'card', 'segmented', 'navigation', 'hero', 'podium', 'rank', 'contest', 'setting', 'switch'}
BOARD_LABELS = {'weight': '重量王者', 'quantity': '數量王者', 'species': '品種王者'}
PERIOD_LABELS = {'month': '月度', 'year': '年度', 'all': '總榜'}
IMAGE_NAMES = {'black': '黑鱲', 'yellow': '黃腳鱲', 'silver': '連尖', 'brown': '泥鯭'}


class Handler(SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass


def screenshot(page, name, full_page=False):
    if directory := os.getenv('UI_P1_SHOTS'):
        target = Path(directory)
        target.mkdir(parents=True, exist_ok=True)
        page.screenshot(path=target / f'{name}.png', animations='disabled', scale='css', full_page=full_page)


def make_page(browser, origin, *, styleguide=False):
    page = browser.new_page(viewport=MOBILE, is_mobile=True, has_touch=True, locale='zh-HK',
                            timezone_id='Asia/Hong_Kong', service_workers='block')
    requests, errors = [], []
    page.on('request', lambda request: requests.append((request.url, request.resource_type)))
    page.on('pageerror', lambda error: errors.append(str(error)))

    def offline(route):
        url = route.request.url
        if url.startswith(origin + '/'):
            return route.continue_()
        if not styleguide and '/@supabase/supabase-js@2' in url:
            return route.fulfill(content_type='application/javascript', body=MOCK_SUPABASE)
        if not styleguide and '/catch-photos/ui-fixture-' in url:
            name = Path(unquote(urlsplit(url).path)).stem.removeprefix('ui-fixture-')
            if name in IMAGE_NAMES:
                return route.fulfill(path=ROOT / f'photos/{IMAGE_NAMES[name]}.webp', content_type='image/webp')
        return route.abort()

    page.route('**/*', offline)
    page.clock.set_fixed_time(datetime.fromisoformat('2026-11-15T11:30:00+08:00'))
    page.add_init_script("""
      localStorage.setItem('sw-cleared-v106', '1');
      localStorage.setItem('hk-fishing-analytics-consent', 'no');
      localStorage.setItem('hkf-tutorial-seen', '1');
    """)
    page.goto(origin + '/index.html' + ('#styleguide' if styleguide else ''))
    return page, requests, errors


def visible_blurs(page):
    return page.evaluate("""() => [...document.querySelectorAll('body *')].filter(el => {
      const style = getComputedStyle(el);
      const blur = style.backdropFilter || style.webkitBackdropFilter;
      return el.getClientRects().length && style.visibility === 'visible' && blur && blur !== 'none';
    }).map(el => el.id || el.className)""")


def exercise_styleguide(browser, origin):
    page, requests, errors = make_page(browser, origin, styleguide=True)
    guide = page.locator('#ui-styleguide')
    expect(guide.get_by_role('heading', name='設計樣板')).to_be_visible()
    expect(page.locator('#app')).to_be_hidden()
    expect(guide).to_contain_text('樣板示範')
    for variant in ('glass', 'fallback'):
        components = guide.locator(f'[data-variant="{variant}"] [data-component]')
        assert set(components.evaluate_all('els => els.map(el => el.dataset.component)')) == COMPONENTS
    tokens = set(re.findall(r'^  (--[\w-]+):', (ROOT / 'lib/ui.css').read_text(), re.M))
    specimens = set(guide.locator('.ui-specimen b').all_text_contents())
    assert specimens == tokens, (tokens - specimens, specimens - tokens)
    assert len(visible_blurs(page)) <= 3
    screenshot(page, 'styleguide', full_page=True)
    page.evaluate("document.documentElement.classList.add('ui-no-blur')")
    assert not visible_blurs(page)
    screenshot(page, 'styleguide-no-blur', full_page=True)
    assert all(url.startswith(origin + '/') and kind not in {'fetch', 'xhr'} for url, kind in requests), requests
    assert not errors, errors
    page.close()


def rgba(value):
    channels = tuple(map(float, re.findall(r'[\d.]+', value)))
    return channels if len(channels) == 4 else (*channels[:3], 1.0)


def composite(color, behind):
    return tuple(value * color[3] + base * (1 - color[3]) for value, base in zip(color[:3], behind))


def luminance(rgb):
    def linear(channel):
        channel /= 255
        return channel / 12.92 if channel <= 0.04045 else ((channel + 0.055) / 1.055) ** 2.4
    return sum(linear(channel) * weight for channel, weight in zip(rgb, (0.2126, 0.7152, 0.0722)))


def contrast(foreground, background):
    lighter, darker = sorted((luminance(foreground), luminance(background)), reverse=True)
    return (lighter + 0.05) / (darker + 0.05)


def assert_contrast(label, text, surface):
    fg = rgba(text.evaluate('el => getComputedStyle(el).color'))
    style = surface.evaluate('el => {const s = getComputedStyle(el); return [s.backgroundColor, s.backgroundImage]}')
    fill = rgba(style[0])
    gradients = [rgba(stop) for stop in re.findall(r'rgba?\([^)]+\)', style[1])]
    # The white/black bounds cover any image pixel underneath a translucent card.
    backgrounds = [conservative[:3] for conservative in gradients] or [
        composite(fill, bound) for bound in [(0, 0, 0), (255, 255, 255)]
    ]
    lowest = min(contrast(composite(fg, background), background) for background in backgrounds)
    assert lowest >= 4.5, (label, lowest, style)


def setup_leaderboard(page):
    page.evaluate("""() => {
      const names = ['釣友 A', '釣友 B', '釣友 C', '釣友 D', '釣友 E', '釣友 F'];
      const fish = ['黑鱲', '黃腳鱲', '連尖', '泥鯭'];
      const images = ['black', 'yellow', 'silver', 'brown'];
      window.fixtureRows = names.map((display_name, i) => ({
        display_name, catch_id:'catch-' + i, entry_id:'entry-' + i, is_mine:i === 3,
        species:fish[i % fish.length], catch_date:'2026-11-' + (14 - i),
        weight_kg:[3.4, 2.6, 2.034, 1.286, 0.85, 0.69][i], like_count:6 - i,
        spot_name:'私密測試釣點', latitude:22.123456, longitude:114.654321,
        photo_url:SB_URL + '/storage/v1/object/public/catch-photos/ui-fixture-' + images[i % images.length] + '.webp'
      }));
      window.fixtureContest = {title:'樣板釣魚賽', subtitle:'賽事示範 <b>報名免費</b>',
        starts_at:'2026-11-20T01:00:00Z', visible:true};
      window.fixtureRank = {rank:4, total:6, value:1.286, gap:0.748};
      state.user = {id:'ui-p1-fixture', display_name:'釣友 D'};
      state.catches = [];
      state.trips = [];
      sb = {rpc: async (name, args) => {
        const length = args?.p_period === 'all' ? 3 : args?.p_period === 'year' ? 2 : 1;
        if (name === 'lb_biggest') return {data:fixtureRows};
        if (name === 'lb_stats') return {data:fixtureRows.map((row, i) => ({
          ...row, catch_count:(18 - 2*i) * length, spot_count:8 - i,
          species_count:(11 - i) * length, biggest_kg:row.weight_kg
        }))};
        if (name === 'lb_my_rank') return {data:args.p_board === 'biggest'
          ? fixtureRank : {rank:4,total:6,value:(args.p_board === 'quantity' ? 12 : 8)*length,
            gap:(args.p_board === 'quantity' ? 2 : 1)*length}};
        if (name === 'get_leaderboard_contest') return {data:fixtureContest};
        if (name === 'get_leaderboard_sponsor') return {data:{
          shop_name:'示範漁具店', address:'地址：樣板街 1 號', prize:'示範獎品'
        }};
        return {data:null};
      }};
      showApp();
      switchView('leaderboard');
    }""")


def exercise_leaderboard(browser, origin):
    page, _, errors = make_page(browser, origin)
    setup_leaderboard(page)
    view = page.locator('#view-leaderboard')
    rank = view.locator('#lb-my-rank')
    podium = view.locator('#lb-podium')
    promo = view.locator('#leaderboard-promo')
    expect(promo).to_contain_text('樣板釣魚賽')
    expect(promo).to_contain_text('賽事示範 <b>報名免費</b>')
    expect(promo.locator('p b')).to_have_count(0)
    expect(rank).to_contain_text('差第三名 1.3 斤')
    assert '全港重量霸主' not in (ROOT / 'index.html').read_text()
    assert 'hk-fishing-v214' in (ROOT / 'sw.js').read_text()
    expect(page.locator('#app-version')).to_have_text('v214')

    page.set_viewport_size({'width': 360, 'height': 844})
    for label in BOARD_LABELS.values():
        view.get_by_role('button', name=label).click()
        expect(podium.locator('.lb-item')).to_have_count(3)
        assert view.evaluate('el => el.scrollWidth === el.clientWidth')
        assert page.evaluate('document.documentElement.scrollWidth === innerWidth')
    view.get_by_role('button', name=BOARD_LABELS['weight']).click()
    expect(rank).to_contain_text('差第三名 1.3 斤')
    expect(view).not_to_contain_text(re.compile(r'私密測試釣點|22\.123456|114\.654321'))
    blurs = visible_blurs(page)
    assert len(blurs) == 3, blurs
    page.locator('#lb-rules-info').click()
    assert len(visible_blurs(page)) <= 3
    page.keyboard.press('Escape')

    def check_contrasts():
        assert_contrast('my rank', rank.locator('strong'), rank)
        assert_contrast('contest headline', promo.locator('h2'), promo.locator('section'))
        for tab in view.locator('.lb-tab').all():
            surface = tab if tab.get_attribute('aria-pressed') == 'true' else tab.locator('..')
            assert_contrast(tab.inner_text(), tab, surface)
        for card in view.locator('.lb-item').all():
            assert_contrast('leaderboard value', card.locator('.lb-value'), card)
            assert_contrast('display name', card.locator('.lb-username'), card)

    check_contrasts()
    page.evaluate("document.documentElement.classList.add('ui-no-blur')")
    assert not visible_blurs(page)
    background = promo.locator('section').evaluate('el => getComputedStyle(el).backgroundColor')
    assert 0.85 < rgba(background)[3] < 1, background
    check_contrasts()
    page.evaluate("document.documentElement.classList.remove('ui-no-blur')")
    page.set_viewport_size(MOBILE)

    page.evaluate("fixtureContest.subtitle = '釣友公開報名'; renderLeaderboardPromo()")
    for board, board_text in BOARD_LABELS.items():
        view.get_by_role('button', name=board_text).click()
        for period, period_text in PERIOD_LABELS.items():
            view.get_by_role('button', name=period_text).click()
            expect(podium.locator('.lb-item')).to_have_count(3)
            expect(rank).to_contain_text('第 4 名')
            page.wait_for_function("document.querySelector('#lb-podium img')?.naturalWidth > 0")
            screenshot(page, f'leaderboard-{board}-{period}')

    view.get_by_role('button', name=BOARD_LABELS['weight']).click()
    view.get_by_role('button', name=PERIOD_LABELS['month']).click()
    expect(rank).to_contain_text('差第三名 1.3 斤')
    view.locator('.lb-list').locator('.lb-item').first.evaluate("el => el.scrollIntoView({block:'center'})")
    screenshot(page, 'leaderboard-weight-month-jin')
    page.evaluate("setPrefWeightUnit('kg')")
    expect(rank).to_contain_text('差第三名 0.74 公斤')
    expect(page.locator('#toast.show')).to_be_hidden()
    view.locator('.lb-list').locator('.lb-item').first.evaluate("el => el.scrollIntoView({block:'center'})")
    screenshot(page, 'leaderboard-weight-month-kg')
    for top_rank in (1, 2, 3):
        page.evaluate("""n => {
          const key = 'my|' + lbCacheKey('biggest', 'month', lbAnchor('month'));
          state.lbCache[key].rows = {rank:n,total:6,value:3.4,gap:0};
          renderLeaderboardView();
        }""", top_rank)
        expect(rank).to_contain_text('已入頭三名！')
        expect(rank).not_to_contain_text('差第三名')
    page.evaluate("""() => {
      const key = lbCacheKey('biggest', 'month', lbAnchor('month'));
      state.lbCache[key].rows = fixtureRows.slice(0, 2);
      state.lbCache['my|' + key].rows = {rank:null,total:2,gap:0.5};
      renderLeaderboardView();
    }""")
    expect(podium.locator('.lb-item')).to_have_count(2)
    expect(rank).not_to_contain_text('差第三名')
    page.evaluate("leaderboardPromo.contest = null; renderLeaderboardPromo()")
    expect(promo).to_contain_text('11月比賽')
    expect(promo).not_to_contain_text('樣板釣魚賽')

    page.locator('.header-settings').click()
    expect(page.get_by_role('heading', name='設定', exact=True)).to_be_focused()
    expect(page.get_by_role('heading', name='通知', exact=True)).to_have_count(0)
    screenshot(page, 'settings')
    assert not errors, errors
    page.close()


def exercise_tide(browser, origin):
    page, requests, errors = make_page(browser, origin)
    page.get_by_text('唔登入，先睇潮汐同天氣').click()
    page.evaluate('tidesLib.ready')
    card = page.locator('.tide-card[data-station="QUB"]')
    expect(card.locator('.tide-explorer')).to_have_attribute('data-source', 'hourly')
    screenshot(page, 'tide-today')
    card.get_by_role('button', name='聽日').click()
    expect(card.get_by_role('button', name='聽日')).to_have_attribute('aria-pressed', 'true')
    screenshot(page, 'tide-tomorrow')
    assert all('weather.gov.hk' not in url and 'data.gov.hk' not in url and 'supabase.co' not in url
               for url, _ in requests), requests
    assert not errors, errors
    page.close()


with ThreadingHTTPServer(('127.0.0.1', 0), partial(Handler, directory=ROOT)) as server, sync_playwright() as p:
    Thread(target=server.serve_forever, daemon=True).start()
    origin = f'http://127.0.0.1:{server.server_port}'
    browser = p.chromium.launch()
    exercise_styleguide(browser, origin)
    print('PASS styleguide: all tokens and components, fallback, zero API requests')
    exercise_leaderboard(browser, origin)
    print('PASS leaderboard and settings: 360 px, blur budget, contrast, units, rank, promo, privacy, v214')
    exercise_tide(browser, origin)
    print('PASS guest tide: local hourly data, today and tomorrow, zero API requests')
    browser.close()
