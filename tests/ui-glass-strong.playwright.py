"""Strong glass routes and before/after screenshots with offline fixtures."""
from contextlib import contextmanager
from datetime import datetime
from functools import partial
from hashlib import sha256
from http.server import ThreadingHTTPServer
from io import BytesIO
import os
from pathlib import Path
import re
import runpy
from statistics import median
import subprocess
import tarfile
from tempfile import TemporaryDirectory
from threading import Thread

from PIL import Image, ImageChops
from playwright.sync_api import expect, sync_playwright

from ui_glass import measure_glass_contrast, open_my_settings, viewport_blurs

ROOT = Path(__file__).resolve().parents[1]
BASELINE = '76d754fa66d5f6886c5c01d8fded68c60fedc03b'
P2 = runpy.run_path(str(Path(__file__).with_name('ui-p2.playwright.py')))
make_page = P2['make_page']
active_view = P2['active_view']
SIZES = ((390, 844), (360, 740))
SHOTS = os.getenv('UI_GLASS_SHOTS')
TILES = os.getenv('UI_GLASS_MAP_TILES') or os.getenv('UI_P2_MAP_TILES')
if TILES:
    os.environ['UI_P2_MAP_TILES'] = TILES

CHROME = '#header-title, .my-account-bar, .my-version, #bottom-nav .nav-label'
HOME_TEXT = CHROME + ', #view-home .ui-quick-action, #view-home .ui-glass-card, #view-home .ui-home-heading'
MY_TEXT = CHROME + ', #view-my :is(.ui-glass-card, .guest-login-prompt, .ui-seg, .filter-row, .founder-banner, .founder-badge, .ms-hint, .ms-empty)'
THEME = re.compile(r'\bui-glass-strong\b')


@contextmanager
def serve(directory):
    with ThreadingHTTPServer(('127.0.0.1', 0), partial(P2['QuietHandler'], directory=directory)) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        yield f'http://127.0.0.1:{server.server_port}'


@contextmanager
def baseline_files():
    if folder := os.getenv('UI_GLASS_BASELINE'):
        yield Path(folder)
        return
    with TemporaryDirectory(prefix='hkf-glass-before-') as folder:
        archive = subprocess.check_output(['git', 'archive', BASELINE], cwd=ROOT)
        with tarfile.open(fileobj=BytesIO(archive)) as files:
            files.extractall(folder, filter='data')
        yield Path(folder)


def screenshot(page, name=None, *, show_above_nav=None):
    scroll = None
    if SHOTS and show_above_nav is not None:
        scroll = page.evaluate('scrollY')
        show_above_nav.evaluate("""el => window.scrollBy(0, Math.max(0,
          el.getBoundingClientRect().bottom - document.getElementById('bottom-nav').getBoundingClientRect().top + 8))""")
    try:
        with Image.open(BytesIO(page.screenshot(animations='disabled', scale='css'))) as captured:
            image = captured.convert('RGB')
    finally:
        if scroll is not None:
            page.evaluate('top => window.scrollTo({top, behavior:"instant"})', scroll)
    if SHOTS and name:
        save_shot(image, name, page.viewport_size)
    return image


def save_shot(image, name, viewport):
    folder = Path(SHOTS)
    folder.mkdir(parents=True, exist_ok=True)
    image.save(folder / f'{name}-{viewport["width"]}x{viewport["height"]}.png')


def frosted_surface(surface, *, pseudo=None, fallback=False, min_blur=14):
    style = surface.evaluate("""(el, pseudo) => {
      const style = getComputedStyle(el, pseudo);
      return {filter:style.backdropFilter || style.webkitBackdropFilter, background:style.backgroundColor};
    }""", pseudo)
    if fallback:
        assert style == {'filter': 'none', 'background': 'rgb(8, 38, 56)'}, style
    else:
        blur = re.search(r'blur\(([\d.]+)px\)', style['filter'])
        channels = tuple(map(float, re.findall(r'[\d.]+', style['background'])))
        assert blur and float(blur[1]) >= min_blur, style
        assert len(channels) == 4 and channels[3] <= .5, style


def verify_theme(page, view):
    expect(page.locator('html')).to_have_class(THEME)
    expect(view).to_have_css('animation-name', 'none')
    page.wait_for_function("""() => {
      const app = document.getElementById('app'), photo = getComputedStyle(app, '::before');
      const main = getComputedStyle(document.getElementById('main'));
      const shops = app.querySelector('#view-shops.active:not(:has(> .mer-detail))');
      const image = shops ? 'merchant-bg.webp' : 'leaderboard-' + app.dataset.lbSky + '.webp';
      const sized = shops ? photo.backgroundSize.includes('cover')
        : photo.backgroundSize.split(', ').every(size => size === '100%' || size === '100% auto')
          && photo.backgroundPosition.includes('50% 0%');
      return photo.position === 'fixed' && photo.backgroundImage.includes(image) &&
        sized && getComputedStyle(app).backgroundColor === 'rgba(0, 0, 0, 0)' &&
        main.backgroundColor === 'rgba(0, 0, 0, 0)' && main.backgroundImage === 'none';
    }""")
    assert page.evaluate('document.documentElement.scrollWidth === document.documentElement.clientWidth')
    assert view.evaluate('el => el.scrollWidth <= el.clientWidth + 1')


def check_blur_budget(page, mode, size, *, limit=8):
    offset = page.evaluate('scrollY')
    scroll_end = page.evaluate('Math.max(0, document.scrollingElement.scrollHeight - innerHeight)')
    broad = []
    for y in sorted({0, offset, *range(0, scroll_end, 240), scroll_end}):
        page.evaluate("y => window.scrollTo({top:y, behavior:'instant'})", y)
        broad.append(viewport_blurs(page))
    page.evaluate("y => window.scrollTo({top:y, behavior:'instant'})", offset)
    maximum = max(broad, key=len)
    assert len(maximum) <= limit, (mode, maximum)
    print(f'BLUR {size[0]} {mode}: top={len(broad[0])}, peak={len(maximum)}')


def check_contrast(page, size, name, selectors, **options):
    ratio, element, label = measure_glass_contrast(page, selectors, whole_view=True, **options)
    print(f'CONTRAST {size[0]} {name}: {ratio:.3f}:1 {element} {label}')
    assert ratio >= 4.5, (name, element, label, ratio)


def assert_list_unblurred(view):
    assert view.locator('.catch-card, .pokedex-card, .species-row').evaluate_all("""cards => cards.every(card => {
      const style = getComputedStyle(card);
      return (style.backdropFilter || style.webkitBackdropFilter || 'none') === 'none';
    })""")


def verify_home_size(home):
    failures = home.evaluate("""view => {
      const failures = [];
      const walker = document.createTreeWalker(view, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const node = walker.currentNode, el = node.parentElement;
        if (!node.textContent.trim() || el.closest('svg') || !el.getClientRects().length) continue;
        if (parseFloat(getComputedStyle(el).fontSize) < 13) failures.push(node.textContent);
      }
      for (const el of view.querySelectorAll('.ui-summary-grid strong, .ui-entry-tile, .ui-home-catch > strong, .ui-home-catch > span')) {
        if (el.getClientRects().length && parseFloat(getComputedStyle(el).fontSize) < 15) failures.push(el.textContent);
      }
      for (const el of view.querySelectorAll('button')) {
        const {width, height} = el.getBoundingClientRect();
        if (width && height && Math.min(width, height) < 44) failures.push(el.textContent || el.getAttribute('aria-label'));
      }
      return failures;
    }""")
    assert not failures, failures


def wait_home(page, *, reading='晴', version='v226'):
    home = active_view(page, 'home', version=version)
    expect(home.locator('#home-summary [data-reading="temp"]')).to_have_text('24.2 °C')
    expect(home.locator('.ui-home-condition')).to_have_text(reading)
    page.evaluate('tidesLib.ready')
    return home


def check_home_layout(page, home):
    page.evaluate("window.scrollTo({top:0, behavior:'instant'})")
    expect(home.get_by_role('button', name='漁具店・船家', exact=True)).to_have_count(1)
    assert home.evaluate("""view => {
      const rect = el => el.getBoundingClientRect();
      const lines = el => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return [...range.getClientRects()].filter(box => box.width && box.height);
      };
      const tiles = [...view.querySelectorAll('.ui-entry-tile')];
      if (tiles.length !== 4 || !tiles.every(tile => rect(tile).top === rect(tiles[0]).top &&
          rect(tile).height === rect(tiles[0]).height)) return false;
      if (tiles.slice(0, 3).some(tile => lines(tile.querySelector('.ui-entry-label')).length !== 1)) return false;
      const shop = tiles[3];
      const labels = [...shop.querySelectorAll('.ui-entry-label > span')].filter(el => rect(el).height);
      if (labels.map(el => el.textContent).join('/') !== '漁具店/船家' ||
          rect(labels[0]).bottom > rect(labels[1]).top ||
          !labels.every(el => lines(el).length === 1 && parseFloat(getComputedStyle(el).fontSize) >= 13)) return false;
      const wind = view.querySelector('.ui-home-wind-speed'), windLines = lines(wind);
      return wind.textContent === '13.5 km/h' && windLines.length === 1 &&
        windLines[0].left >= rect(wind).left && windLines[0].right <= rect(wind).right;
    }""")
    hero = home.locator('.ui-home-hero')
    quick = hero.locator('.ui-quick-action')
    header = page.locator('#header')
    expect(header).to_have_text('')
    expect(header.locator('.header-settings')).to_have_count(0)
    photo_box, quick_box, header_box = [item.bounding_box() for item in (hero, quick, header)]
    if page.viewport_size['width'] == 390:
        assert 300 <= photo_box['height'] <= 340, photo_box
    assert photo_box['y'] <= header_box['y'] < quick_box['y']
    assert header_box['y'] + header_box['height'] < quick_box['y']
    assert photo_box['y'] + photo_box['height'] >= quick_box['y'] + quick_box['height']
    return photo_box['height']


def top_gap(element, pseudo=None):
    gap = element.evaluate("""(el, pseudo) => {
      const box = el.getBoundingClientRect();
      const top = box.top + (pseudo ? parseFloat(getComputedStyle(el, pseudo).top) : 0);
      return top - document.getElementById('header').getBoundingClientRect().bottom;
    }""", pseudo)
    assert 16 <= gap <= 28, gap
    return gap


def check_home_photo(home):
    header = home.page.locator('#header')
    for property_name, value in (
        ('background-color', 'rgba(0, 0, 0, 0)'), ('background-image', 'none'),
        ('backdrop-filter', 'none'), ('border-bottom-width', '0px'), ('box-shadow', 'none'),
    ):
        expect(header).to_have_css(property_name, value)
    hero = home.locator('.ui-home-hero')
    expect(hero).to_have_css('background-image', re.compile('record-hero.webp'))
    expect(hero).to_have_css('background-color', 'rgb(10, 61, 83)')
    expect(hero).to_have_css('background-size', 'cover, auto 118%')
    expect(hero).to_have_css('backdrop-filter', 'none')
    expect(hero.locator('.ui-quick-action')).to_have_css('backdrop-filter', 'none')


def home_and_my(browser, origin, size):
    page, check = make_page(browser, origin, size)
    page.emulate_media(reduced_motion='reduce')
    home = wait_home(page)
    verify_theme(page, home)
    verify_home_size(home)
    home_photo_height = check_home_layout(page, home)
    check_home_photo(home)
    for selector in ('#bottom-nav', '#home-summary', '.ui-entry-tile'):
        frosted_surface(page.locator(selector).first)
    check_blur_budget(page, 'home', size)
    check_contrast(page, size, 'home', HOME_TEXT)
    screenshot(page, 'home-day', show_above_nav=home.locator('.ui-home-catch').last)

    page.clock.set_fixed_time(datetime.fromisoformat('2026-11-15T21:30:00+08:00'))
    page.evaluate('renderHomeView()')
    assert check_home_layout(page, wait_home(page, reading='天晴（夜間）')) == home_photo_height
    check_blur_budget(page, 'home-night', size)
    check_contrast(page, size, 'home-night', HOME_TEXT)
    screenshot(page, 'home-night')

    page.clock.set_fixed_time(datetime.fromisoformat('2026-11-16T11:30:00+08:00'))
    page.evaluate('renderHomeView()')
    wait_home(page)
    page.evaluate("""() => {
      (window.HKF?.session || sessionStorage).setItem('hkf-split-dismissed', '1');
      state.founderNo = 1;
      state.founderRemaining = 98;
    }""")
    nav_my = page.locator('#bottom-nav [data-view="my"]')
    nav_my.click()
    my = active_view(page, 'my')
    tabs = my.locator('.my-sub-tabs [type="button"]')
    expect(my.locator('.my-account-founder .founder-badge')).to_be_visible()
    verify_theme(page, my)
    assert top_gap(my.locator('.my-account-bar')) == 24
    assert my.locator('.my-account-bar').bounding_box()['y'] < my.locator('.my-sub-tabs').bounding_box()['y']
    frosted_surface(my.locator('.my-sub-tabs'))
    frosted_surface(my.locator('.biggest-card'))
    frosted_surface(my.locator('.stat-card').first)
    screenshot(page, 'my-log')
    my.get_by_role('button', name='各魚種數量', exact=False).click()
    my.get_by_role('button', name='全部記錄', exact=False).click()
    assert_list_unblurred(my)
    check_blur_budget(page, 'my-log', size)
    check_contrast(page, size, 'my-log', MY_TEXT)

    tabs.nth(1).click()
    page.evaluate('window.scrollTo(0, 0)')
    expect(my.locator('.pokedex-card').first).to_be_visible()
    frosted_surface(my.locator('.pokedex-progress-box'))
    assert_list_unblurred(my)
    verify_theme(page, my)
    check_blur_budget(page, 'my-pokedex', size)
    check_contrast(page, size, 'my-pokedex', MY_TEXT)
    screenshot(page, 'my-pokedex')

    tabs.get_by_text('我的統計', exact=True).click()
    page.evaluate('window.scrollTo(0, 0)')
    expect(my.locator('.ms-kpi').first).to_be_visible()
    frosted_surface(my.locator('.ms-fish-area .ms-card').first, min_blur=1)
    check_blur_budget(page, 'my-stats', size)
    check_contrast(page, size, 'my-stats', MY_TEXT)
    screenshot(page, 'my-stats')

    page.locator('#bottom-nav [data-view="home"]').click()
    wait_home(page)
    page.evaluate("document.documentElement.classList.add('ui-no-blur')")
    check_fallback(page, size, 'css', screenshot_variants=True)
    page.evaluate("document.documentElement.classList.remove('ui-no-blur')")

    page.locator('#bottom-nav [data-view="home"]').click()
    wait_home(page)
    cdp = page.context.new_cdp_session(page)
    cdp.send('Emulation.setEmulatedMedia', {'features': [{'name': 'prefers-reduced-transparency', 'value': 'reduce'}]})
    assert page.evaluate("matchMedia('(prefers-reduced-transparency: reduce)').matches")
    check_fallback(page, size, 'reduced-transparency')
    cdp.detach()
    assert not check['errors'] and not check['supabase'], check
    page.close()


def check_fallback(page, size, reason, *, screenshot_variants=False):
    home = active_view(page, 'home')
    assert not viewport_blurs(page), viewport_blurs(page)
    for selector in ('#bottom-nav', '#home-summary', '.ui-entry-tile', '.ui-home-catch'):
        frosted_surface(page.locator(selector).first, fallback=True)
    check_home_photo(home)
    check_contrast(page, size, f'home-{reason}', HOME_TEXT)
    if screenshot_variants:
        screenshot(page, 'home-no-blur')
    page.locator('#bottom-nav [data-view="my"]').click()
    my = active_view(page, 'my')
    my.get_by_role('button', name='魚獲記錄').click()
    assert not viewport_blurs(page), viewport_blurs(page)
    for selector in ('.my-sub-tabs', '.biggest-card', '.stat-card', '.catch-card'):
        frosted_surface(my.locator(selector).first, fallback=True)
    check_contrast(page, size, f'my-log-{reason}', MY_TEXT)
    if screenshot_variants:
        screenshot(page, 'my-log-no-blur')
    print(f'FALLBACK {size[0]} {reason}: 0 visible blurs on home and my log')


def guest_and_styleguide(browser, origin, size):
    page, check = make_page(browser, origin, size, logged_in=False)
    page.emulate_media(reduced_motion='reduce')
    expect(page.locator('#login-screen .login-card')).to_be_visible()
    expect(page.locator('html')).not_to_have_class(THEME)
    page.get_by_role('button', name='唔登入，先睇潮汐同天氣 →').click()
    home = wait_home(page)
    verify_theme(page, home)
    verify_home_size(home)
    check_blur_budget(page, 'guest-home', size)
    check_contrast(page, size, 'guest-home', HOME_TEXT)
    screenshot(page, 'home-guest', show_above_nav=home.locator('.ui-home-empty button'))
    page.locator('#bottom-nav [data-view="my"]').click()
    my = active_view(page, 'my')
    prompt = my.locator('.guest-login-prompt')
    expect(prompt).to_be_visible()
    verify_theme(page, my)
    frosted_surface(prompt)
    check_blur_budget(page, 'guest-my', size)
    check_contrast(page, size, 'guest-my', MY_TEXT)
    prompt.locator('button[onclick="renderLoginScreen()"]').click()
    expect(page.locator('#login-screen .login-card')).to_be_visible()
    expect(page.locator('html')).not_to_have_class(THEME)
    assert not check['errors'] and not check['supabase'], check
    page.close()

    page, check = make_page(browser, origin, size, path='#styleguide')
    specimens = page.locator('.ui-strong-section')
    specimens.locator('summary').click()
    for fallback, variant in ((False, '.ui-strong-stage:not(.ui-no-blur)'), (True, '.ui-strong-stage.ui-no-blur')):
        sample = specimens.locator(variant).locator('.ui-glass-strong-card')
        frosted_surface(sample, fallback=fallback)
    specimens.evaluate("el => el.scrollIntoView({block:'start'})")
    screenshot(page, 'styleguide-strong')
    assert not check['errors'] and not check['supabase'], check
    page.close()


def focus_section(locator):
    locator.evaluate("""el => {
      const header = document.getElementById('header').getBoundingClientRect().bottom;
      window.scrollBy({top:el.getBoundingClientRect().top - header - 8, behavior:'instant'});
    }""")


def check_solid_fallback(page, names):
    for name in names:
        style = page.locator(name).first.evaluate("""el => {
          const s = getComputedStyle(el);
          return {background:s.backgroundColor, filter:s.backdropFilter || s.webkitBackdropFilter};
        }""")
        assert style == {'background': 'rgb(8, 38, 56)', 'filter': 'none'}, (name, style)


def verify_controls(view, selectors):
    controls = view.locator(selectors)
    assert controls.count()
    assert controls.evaluate_all("""els => els.every(el => {
      const {width,height} = el.getBoundingClientRect();
      return !height || Math.min(width,height) >= 44;
    })"""), selectors


def verify_fields(view):
    fields = view.locator('.form-input, .form-select, .form-textarea, .weight-unit-select, .modal-input')
    assert fields.count()
    assert fields.evaluate_all("""els => {
      const dark = style => style.color === 'rgb(16, 47, 64)' && style.backgroundColor === 'rgb(243, 249, 252)';
      return els.every(el => {
        const rect = el.getBoundingClientRect();
        if (!rect.height) return true;
        const style = getComputedStyle(el);
        return rect.height >= 44 && parseFloat(style.fontSize) >= 16 && style.colorScheme === 'light' &&
          dark(style) && [...el.options || []].every(option => dark(getComputedStyle(option)));
      });
    }""")


def check_route(page, view, size, name, *, extras='', svg=False, repeats=None, fallback=False, limit=8):
    verify_theme(page, view)
    if repeats:
        assert_unblurred(view.locator(repeats))
    text = f'{CHROME}, #{view.get_attribute("id")}' + (', ' + extras if extras else '')
    check_blur_budget(page, name, size, limit=limit)
    check_contrast(page, size, name, text, svg=svg)
    if fallback:
        page.evaluate("document.documentElement.classList.add('ui-no-blur')")
        check_blur_budget(page, f'{name}-no-blur', size, limit=0)
        check_contrast(page, size, f'{name}-no-blur', text, svg=svg)
        if name in ('leaderboard', 'record'):
            screenshot(page, f'{name}-no-blur')
        page.evaluate("document.documentElement.classList.remove('ui-no-blur')")


def assert_unblurred(locators):
    assert locators.count()
    assert locators.evaluate_all("""els => els.every(el => {
      return ['', '::before', '::after'].every(pseudo => {
        const s = getComputedStyle(el, pseudo || null);
        return (s.backdropFilter || s.webkitBackdropFilter || 'none') === 'none' ||
          (pseudo && ['none', 'normal'].includes(s.content));
      });
    })"""), locators


def audit_dialog(page, size, name, sheet, *, svg=False):
    locator = page.locator(sheet)
    expect(locator).to_be_visible()
    style = locator.evaluate("""el => {
      const s = getComputedStyle(el);
      return [s.backgroundColor, s.backdropFilter || s.webkitBackdropFilter || 'none'];
    }""")
    channels = re.findall(r'[\d.]+', style[0])
    assert style[1] == 'none' and (len(channels) == 3 or float(channels[3]) >= .92), (name, style)
    is_map = name.startswith('map-')
    blurs = viewport_blurs(page)
    assert len(blurs) <= (5 if is_map else 1), (name, blurs)
    print(f'BLUR {size[0]} {name}: top={len(blurs)}, peak={len(blurs)}')
    if not is_map:
        verify_controls(locator, 'button, .modal-close')
    scroller = sheet + ' .leaflet-popup-content' if is_map else sheet
    check_contrast(page, size, name, sheet, overlay=sheet, scroller=scroller, svg=svg)


def seed_leaderboard(page):
    photos = ['黑鱲', '黃腳鱲', '連尖', '泥鯭']

    def picture(route):
        index = int(route.request.url.split('glass-fixture-')[-1].split('.')[0])
        photo = ROOT / 'photos' / f'{photos[index % len(photos)]}.webp'
        route.fulfill(path=photo, content_type='image/webp')

    page.route('**/catch-photos/glass-fixture-*.webp', picture)
    page.route('https://fixture-assets.invalid/prize.webp',
               lambda route: route.fulfill(path=ROOT / 'assets/lau-fau-shan.webp', content_type='image/webp'))
    page.evaluate("""photos => {
      const original = sb.rpc;
      state.lbCache = {};
      const rows = ['釣友 Ａ', '釣友 Ｂ', '釣友 Ｃ', '示範釣友', '釣友 Ｄ', '釣友 Ｅ'].map((display_name, i) => ({
        display_name, catch_id:'glass-catch-' + i, entry_id:'glass-entry-' + i, is_mine:i === 3,
        species:photos[i % photos.length], catch_date:'2026-11-' + (14 - i),
        weight_kg:[3.4, 2.6, 2.034, 1.286, .85, .69][i], like_count:6 - i, liked:i % 2 === 1,
        photo_url:SB_URL + '/storage/v1/object/public/catch-photos/glass-fixture-' + i + '.webp'
      }));
      sb.rpc = async (name, args) => {
        if (name === 'lb_biggest') return {data:rows};
        if (name === 'lb_my_rank') return {data:{rank:4, total:6, value:1.286, gap:.748}};
        if (name === 'get_leaderboard_contest') return {data:{title:'樣板釣魚賽',
          subtitle:'免費報名', starts_at:'2026-11-20T01:00:00Z', visible:true}};
        if (name === 'get_leaderboard_sponsor') return {data:{shop_name:'示範漁具店',
          address:'樣板街 1 號', prize:'釣魚用品', prize_image_url:'https://fixture-assets.invalid/prize.webp'}};
        return original(name, args);
      };
    }""", photos)


def seed_map(page):
    page.wait_for_function('!!window.L')
    page.evaluate("""() => {
      const foreign = state.catches.find(c => c.species === '別人嘅魚');
      if (foreign) Object.assign(foreign, {latitude:22.288, longitude:114.211});
      L.Map.mergeOptions({fadeAnimation:false, inertia:false});
      const panBy = L.Map.prototype.panBy;
      L.Map.include({panBy(offset, options) {
        return panBy.call(this, offset, {...options, animate:false});
      }});
      const tileLayer = L.tileLayer;
      L.tileLayer = (_, options) => tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', options);
    }""")
    transparent = BytesIO()
    Image.new('RGBA', (1, 1)).save(transparent, format='PNG')

    def tile(route):
        name = route.request.url.removeprefix('https://tile.openstreetmap.org/')
        path = Path(TILES) / name if TILES else None
        if path and path.is_file():
            route.fulfill(path=path, content_type='image/png')
        else:
            route.fulfill(body=transparent.getvalue(), content_type='image/png')

    page.route('https://tile.openstreetmap.org/**', tile)


def capture_routes(browser, origin, size, *, baseline=False):
    page, check = make_page(browser, origin, size)
    page.emulate_media(reduced_motion='reduce')
    images = {}
    version = 'v216' if baseline else 'v226'

    def route_view(name):
        return active_view(page, name, version=version)

    def capture(name):
        if SHOTS:
            images[name] = screenshot(page, None if baseline else name)

    def audit(view, name, **options):
        if baseline:
            expect(page.locator('html')).not_to_have_class(THEME)
        else:
            check_route(page, view, size, name, **options)

    home = wait_home(page, version=version)
    page.wait_for_function('state.catches.some(c => c.id === "newest")')
    capture('home-day')
    page.evaluate("""() => {
      (window.HKF?.session || sessionStorage).setItem('hkf-split-dismissed', '1');
      state.founderNo = 1;
      state.founderRemaining = 98;
    }""")
    nav = page.locator('#bottom-nav')
    nav.locator('[data-view="my"]').click()
    my = route_view('my')
    capture('my-log')
    my.get_by_role('button', name='魚種圖鑑').click()
    capture('my-pokedex')
    my.get_by_role('button', name='我的統計').click()
    capture('my-stats')
    nav.locator('[data-view="home"]').click()
    home = wait_home(page, version=version)

    if baseline:
        page.locator('.header-settings').click()
    else:
        open_my_settings(page)
    settings = page.locator('#name-modal')
    expect(settings.get_by_role('heading', name='設定')).to_be_focused()
    capture('settings')
    if not baseline:
        expect(page.locator('html')).to_have_class(THEME)
        assert settings.evaluate("""el => {
          const style = getComputedStyle(el);
          return style.position === 'fixed' && style.backgroundSize.split(', ').every(size => size === '100%' || size === '100% auto') &&
            style.backgroundPosition.includes('50% 0%') &&
            style.backgroundImage.includes('leaderboard-' + el.closest('#app').dataset.lbSky + '.webp');
        }""")
        frosted_surface(settings.locator('.settings-bar'))
        assert_unblurred(settings.locator('.settings-row'))
        verify_controls(settings, '.settings-row, .settings-back, .settings-toggle')
        check_blur_budget(page, 'settings', size)
        check_contrast(page, size, 'settings', '#name-modal', overlay='#name-modal', scroller='#settings-content')
        toggle = settings.locator('#analytics-toggle-btn')
        track = settings.locator('#analytics-toggle-btn + .settings-switch-track')
        knob = track.evaluate("el => getComputedStyle(el, '::after').transform")
        toggle.check()
        assert track.evaluate("el => getComputedStyle(el, '::after').transform") != knob
        toggle.uncheck()
    if not baseline:
        for dialog_id, open_label in (('settings-name-dialog', '釣友名稱'), ('settings-password-dialog', '設定／更改密碼')):
            settings.get_by_role('button', name=open_label).click()
            sheet = f'#{dialog_id} .modal-sheet'
            audit_dialog(page, size, dialog_id, sheet)
            verify_fields(page.locator(sheet))
            page.locator(sheet).get_by_role('button', name='取消').click()
        page.evaluate("document.documentElement.classList.add('ui-no-blur')")
        check_solid_fallback(page, ['.settings-bar', '.settings-card'])
        check_blur_budget(page, 'settings-no-blur', size, limit=0)
        check_contrast(page, size, 'settings-no-blur', '#name-modal', overlay='#name-modal', scroller='#settings-content')
        page.evaluate("document.documentElement.classList.remove('ui-no-blur')")
    settings.get_by_role('button', name='‹ 返回').click()
    expect(settings).to_be_hidden()
    expect(page.locator('html')).to_have_class(THEME)
    if not baseline:
        nav.locator('[data-view="home"]').click()
        home = wait_home(page, version=version)

    home.get_by_role('button', name='漁具店・船家', exact=True).click()
    shops = route_view('shops')
    if baseline:
        expect(shops.get_by_role('link', name='商戶登記')).to_have_attribute('href', 'https://m.me/61595029872121')
        expect(shops.locator('ul, ol, img')).to_have_count(0)
    else:
        expect(shops.locator('.mer-category-photo')).to_have_count(2)
    audit(shops, 'shops', fallback=True)
    capture('shops')
    shops.get_by_role('button', name='‹ 返回').click()

    seed_leaderboard(page)
    if baseline:
        nav.locator('[data-view="leaderboard"]').click()
    else:
        nav.locator('[data-view="community"]').click()
        page.locator('#view-community').get_by_role('button', name='排行榜', exact=True).click()
    leaderboard = route_view('leaderboard')
    expect(leaderboard.locator('.lb-podium .lb-item')).to_have_count(3)
    expect(leaderboard.locator('.lb-list .lb-item')).to_have_count(3)
    expect(leaderboard.locator('#lb-my-rank')).to_contain_text('第 4 名')
    expect(leaderboard.locator('.lb-sponsor-image')).to_have_css('object-fit', 'contain')
    # The sponsor fixture's intrinsic size shifts the podium until the image loads.
    page.wait_for_function("document.querySelector('.lb-sponsor-image')?.naturalWidth > 0")
    audit(leaderboard, 'leaderboard', repeats='.lb-item', fallback=True)
    capture('leaderboard')
    focus_section(leaderboard.locator('#lb-my-rank'))
    capture('leaderboard-my-rank')
    focus_section(leaderboard.locator('#lb-podium'))
    page.wait_for_function("document.querySelector('#lb-podium img').naturalWidth > 0")
    capture('leaderboard-podium')
    if not baseline:
        page.locator('#lb-rules-info').click()
        audit_dialog(page, size, 'leaderboard-rules', '#lb-rules-modal .modal-sheet')
        page.keyboard.press('Escape')

    nav.locator('[data-view="home"]').click()
    wait_home(page, version=version).locator('.ui-summary-link').click()
    weather = route_view('weather')
    expect(weather.locator('.tide-explorer[data-source="hourly"]')).to_have_count(12)
    if not baseline:
        marks = weather.locator('svg .tide-event-symbol')
        assert marks.count() and marks.evaluate_all("""els => els.every(el => {
          const style = getComputedStyle(el);
          return style.stroke === 'rgb(8, 38, 56)' &&
            ['rgb(255, 193, 140)', 'rgb(182, 244, 248)'].includes(style.fill);
        })""")
        expect(weather.locator('.tide-explorer[data-motion="idle"]')).to_have_count(12)
    audit(weather, 'tide', svg=True, repeats='.tide-card', fallback=True)
    capture('tide')
    weather.get_by_role('button', name='天氣', exact=True).click()
    expect(weather.locator('.weather-card')).to_have_count(12)
    expect(weather.locator('.weather-card-score-val').first).to_have_text('95')
    audit(weather, 'weather-day', svg=True, repeats='.weather-card', fallback=True)
    capture('weather-day')
    if not baseline:
        page.clock.set_fixed_time(datetime.fromisoformat('2026-11-15T21:30:00+08:00'))
        page.evaluate("document.dispatchEvent(new Event('visibilitychange')); switchWeatherTab('weather')")
        expect(weather.locator('[data-weather="moon"]').first).to_be_visible()
        expect(weather.locator('.weather-card-desc').first).to_have_text('天晴（夜間）')
        audit(weather, 'weather-night', svg=True, repeats='.weather-card')
        capture('weather-night')
        page.clock.set_fixed_time(datetime.fromisoformat('2026-11-15T11:30:00+08:00'))

    seed_map(page)
    nav.locator('[data-view="map"]').click()
    view_map = route_view('map')
    page.wait_for_function('mapMarkers.length === 1 && state.geoStatus === "denied"')
    if TILES:
        page.wait_for_function("""() => [...document.querySelectorAll('#map-canvas img.leaflet-tile-loaded')]
          .some(tile => tile.naturalWidth)""")
    attribution = view_map.locator('.leaflet-control-attribution')
    expect(attribution).to_contain_text('OpenStreetMap')
    expect(attribution).to_contain_text('MapTiler')
    expect(attribution).to_be_in_viewport()
    audit(view_map, 'map-overlay', fallback=True, limit=5)
    capture('map-overlay')
    if not baseline:
        assert view_map.locator('.leaflet-tile-pane, img.leaflet-tile').evaluate_all(
            "tiles => tiles.length > 1 && tiles.every(tile => getComputedStyle(tile).filter === 'none')")
        assert view_map.locator('#map-canvas').evaluate("el => getComputedStyle(el).backgroundColor === 'rgb(232, 240, 232)'")
        page.evaluate('mapMarkers[0].openPopup()')
        page.wait_for_function('!mapInstance._panAnim?._inProgress')
        catch_popup = view_map.locator('.leaflet-popup-content-wrapper')
        expect(catch_popup).to_contain_text(P2['PRIVATE_SPOT'])
        expect(catch_popup).not_to_contain_text(re.compile('別人嘅魚|別人嘅釣點'))
        audit_dialog(page, size, 'map-catch-popup', '.leaflet-popup-content-wrapper')
        page.evaluate("""() => {
          mapInstance.closePopup();
          if (!tideStationMarkers.length) addTideStationMarkers();
          const station = tidesLib.getStationMeta('QUB');
          mapInstance.setView([station.lat, station.lng], 11, {animate:false});
          tideStationMarkers.find(m => m._stationCode === station.code).openPopup();
        }""")
        expect(view_map.locator('.tide-popup-name')).to_have_text('鰂魚涌')
        page.wait_for_function('!mapInstance._panAnim?._inProgress')
        verify_controls(view_map, '.tide-popup-action, .leaflet-popup-close-button')
        audit_dialog(page, size, 'map-tide-popup', '.leaflet-popup-content-wrapper', svg=True)
        capture('map-tide-popup')
        view_map.get_by_role('button', name='睇 3 日潮汐').click()
        weather = route_view('weather')
        expect(weather.locator('.tide-card[data-station="QUB"]')).to_be_in_viewport()

    nav.locator('[data-view="record"]').click()
    record = route_view('record')
    if not baseline:
        audit_dialog(page, size, 'record-trip-dialog', '#record-trip-dialog')
    page.locator('#record-trip-dialog').get_by_role('button', name='取消').click()
    expect(record.locator('#species-selector .sp-card').first).to_be_visible()
    if not baseline:
        date_control = record.locator('.catch-datetime summary')
        record.locator('.catch-defaults > summary').click()
        date_control.click()
        verify_fields(record)
        date_control.click()
        record.locator('.catch-defaults > summary').click()
        page.evaluate('window.scrollTo(0, 0)')
        verify_tutorial_record(record)
        expect(record.locator('.record-hero, .sp-pin-toggle')).to_have_count(0)
        expect(record.locator('#gps-btn')).to_have_css('font-size', '15px')
        verify_controls(record, '.sp-card, .catch-datetime summary, #gps-btn, #catch-upload, #proof-upload, #catch-gallery-button, .btn')
    audit(record, 'record', repeats='.sp-card', fallback=True)
    capture('record')
    focus_section(record.locator('.record-section').first)
    capture('record-middle')
    focus_section(record.locator('#catch-upload'))
    capture('record-photos-submit')

    nav.locator('[data-view="home"]').click()
    home = wait_home(page, version=version)
    home.locator('.ui-home-hero' if baseline else '.ui-quick-action').click()
    trips = route_view('trips')
    if not baseline:
        expect(trips.locator('#trip-gps-status')).to_contain_text('已拒絕位置權限')
        verify_fields(trips)
        verify_tutorial_trips(trips)
        expect(trips.locator('.trip-card, .trip-empty')).to_have_count(0)
        start = trips.locator('button[onclick="confirmStartTrip();"]')
        expect(start).to_be_disabled()
        expect(start).to_have_css('border-style', 'dashed')
        expect(start).to_have_css('background-color', 'rgb(8, 38, 56)')
        audit(trips, 'trips-picker')
        capture('trips-picker')
        trips.get_by_role('button', name='取消').click()
        route_view('home')
        expect(trips.locator('.start-trip-btn')).to_have_count(0)
        page.evaluate('goToTripsHome()')
    expect(trips.locator('.start-trip-btn')).to_be_visible()
    expect(trips.locator('.start-trip-btn')).to_have_count(1)
    audit(trips, 'trips-start', fallback=True)
    capture('trips-start')
    if not baseline:
        expect(trips.locator('.trip-card, .trip-empty')).to_have_count(0)
        verify_controls(trips, 'button')
        page.evaluate('openMyTrips()')
        history = route_view('my').locator('.my-trip-history')
        focus_section(history.locator('.trip-card').first)
        capture('trips-history')
        history.locator('.trip-card').first.click()
        expect(trips.locator('.trip-detail-title')).to_have_text('示範已結束行程')
        audit(trips, 'trips-detail')
        capture('trips-detail')
        page.evaluate("state.justEndedTripId = 'ended-fixture'; renderTripsView()")
        expect(trips.locator('.trip-ended-title')).to_have_text('行程已結束')
        audit(trips, 'trips-end-summary')
        capture('trips-end-summary')
        trips.get_by_role('button', name='← 返回行程列表').click()

    nav.locator('[data-view="home"]').click()
    wait_home(page, version=version).get_by_role('button', name='我的行程').click()
    history = route_view('trips' if baseline else 'my')
    expect(history.locator('.start-trip-btn')).to_have_count(0)
    audit(history, 'my-trips', repeats='.trip-card')
    capture('my-trips')
    if not baseline:
        exercise_active_banner(page, size, capture)
        score_card = exercise_dialogs(page, size, capture)
        verify_route_fallbacks(page, size)
    else:
        score_card = share_preview(page)
    assert not check['errors'] and not check['supabase'], check
    page.context.close()
    return images, score_card


def verify_tutorial_record(record):
    for selector in ('#catch-weight', '#catch-upload', '#proof-upload', 'button[onclick="submitCatch()"]', '#catch-gallery-button'):
        expect(record.locator(selector)).to_have_count(1)
    options = record.locator('#species-selector .sp-card')
    names = options.evaluate_all('els => els.map(el => el.dataset.species)')
    assert names and len(names) == len(set(names)), names
    options.first.locator('.sp-name').click()
    expect(options).to_have_count(1)
    record.get_by_role('button', name='更改魚種').click()


def verify_tutorial_trips(trips):
    expect(trips.locator('.start-trip-btn')).to_have_count(0)
    for selector in ('#trip-gps-btn', '#trip-method-select', '#trip-bait-select', 'button[onclick="confirmStartTrip();"]'):
        expect(trips.locator(selector)).to_have_count(1)


def exercise_active_banner(page, size, capture):
    page.evaluate("""() => {
      state.activeTrip = {id:'glass-active-trip', spot:'示範進行中釣點', startedAt:new Date(Date.now() - 900000).toISOString()};
      renderActiveTripBanner();
      switchView('record');
    }""")
    record = active_view(page, 'record')
    banner = page.locator('.active-trip-banner')
    frosted_surface(banner)
    verify_controls(banner, '.atb-actions button')
    check_route(page, record, size, 'record-active-trip', extras='.active-trip-banner')
    capture('record-active-trip')
    for route in ('home', 'my', 'leaderboard', 'map'):
        page.evaluate('name => switchView(name)', route)
        active_view(page, route)
        check_blur_budget(page, f'{route}-active-trip', size, limit=5 if route == 'map' else 8)
        expect(banner.locator('.atb-spot')).to_be_hidden() if route == 'home' else expect(banner.locator('.atb-spot')).to_be_visible()
    page.evaluate('state.activeTrip = null; renderActiveTripBanner(); switchView("my")')


def share_preview(page):
    page.evaluate("shareCatch('newest')")
    expect(page.locator('#share-modal .sc-box')).to_be_visible()
    page.wait_for_function('state.scoreCard?.file')
    data_url = page.evaluate('state.scoreCard.dataUrl')
    photo = page.locator('#share-modal .sc-ph').bounding_box()
    return sha256(data_url.encode('ascii')).hexdigest(), (photo['width'], photo['height'])


def exercise_dialogs(page, size, capture):
    preview = share_preview(page)
    audit_dialog(page, size, 'share-dialog', '#share-modal .modal-sheet')
    capture('share-dialog')
    page.locator('#share-modal .modal-close').click()
    page.evaluate("document.getElementById('consent-modal').classList.add('show')")
    audit_dialog(page, size, 'consent-dialog', '#consent-modal .modal-sheet')
    page.locator('#consent-modal').get_by_role('button', name='只記基本資料').click()
    expect(page.locator('#consent-modal')).to_be_hidden()
    page.evaluate("""() => {
      const payload = {s:'泥鯭', w:1.2, d:'2026-11-15', t:'11:30', i:'🐟', p:'香港',
        u:'示範釣友', b:'沙蟲', m:'手絲', l:15, n:'示範魚獲'};
      const url = new URL(location.href);
      url.searchParams.set('share', btoa(unescape(encodeURIComponent(JSON.stringify(payload)))));
      history.replaceState(history.state, '', url);
      checkSharedCatch();
    }""")
    audit_dialog(page, size, 'import-dialog', '#import-modal .modal-sheet')
    page.locator('#import-modal').get_by_role('button', name='稍後再講').click()
    expect(page.locator('#import-modal')).to_be_hidden()
    return preview


def verify_route_fallbacks(page, size):
    selectors = {
        'home': '#home-summary', 'my': '.my-sub-tabs', 'leaderboard': '#lb-my-rank',
        'record': '.record-form-card', 'trips': '.trip-start-content', 'map': '.map-overlay',
        'weather': '.ui-weather-tabs', 'shops': '.mer-category',
    }
    cdp = page.context.new_cdp_session(page)
    for reason in ('reduced-transparency', 'unsupported-filter'):
        if reason == 'reduced-transparency':
            cdp.send('Emulation.setEmulatedMedia', {'features': [
                {'name': 'prefers-reduced-transparency', 'value': 'reduce'}
            ]})
            assert page.evaluate("matchMedia('(prefers-reduced-transparency: reduce)').matches")
        else:
            cdp.send('Emulation.setEmulatedMedia', {'features': []})
            # Apply the actual @supports declarations in Chromium, where backdrop-filter is supported.
            css = page.evaluate("""() => {
              const sheet = [...document.styleSheets].find(s => s.href && new URL(s.href).pathname.endsWith('/lib/ui.css'));
              const fallback = [...sheet.cssRules].find(rule => rule instanceof CSSSupportsRule &&
                rule.conditionText.startsWith('not') && [...rule.cssRules].some(r => r.selectorText === 'html.ui-glass-strong'));
              return [...fallback.cssRules].map(rule => rule.cssText).join(' ');
            }""")
            assert css
            page.add_style_tag(content=css)
        for route, selector in selectors.items():
            page.evaluate('name => switchView(name)', route)
            active_view(page, route)
            if route == 'record':
                page.locator('#record-trip-dialog').get_by_role('button', name='取消').click()
            check_solid_fallback(page, [selector])
            assert not viewport_blurs(page), (route, viewport_blurs(page))
        print(f'FALLBACK {size[0]} {reason}: solid cards and 0 visible blurs on all routes')
    cdp.detach()


def compare_baseline(browser, before_origin, origin, size):
    after, updated_score = capture_routes(browser, origin, size)
    if not SHOTS:
        return
    before, original_score = capture_routes(browser, before_origin, size, baseline=True)
    assert original_score == updated_score, (original_score, updated_score)
    print(f'PASS {size[0]} share canvas SHA-256 and preview dimensions match {BASELINE[:7]}')
    assert before.keys() <= after.keys()
    for name, original in before.items():
        updated = after[name]
        if name not in ('home-day', 'my-log', 'my-pokedex', 'my-stats'):
            delta = ImageChops.difference(original, updated)
            channels = delta.split()
            peak = ImageChops.lighter(channels[0], ImageChops.lighter(channels[1], channels[2]))
            different = sum(peak.histogram()[5:])
            assert different >= size[0] * size[1] * .15, (name, different)
        portrait = Image.new('RGB', (2 * size[0], size[1]))
        portrait.paste(original, (0, 0))
        portrait.paste(updated, (size[0], 0))
        save_shot(portrait, f'{name}-before-after', {'width': size[0], 'height': size[1]})


def scrolling_performance(browser, origin):
    page, check = make_page(browser, origin, (360, 740))
    wait_home(page)
    page.wait_for_function('state.trips.length >= 1')
    page.evaluate("""() => {
      const catches = state.catches.filter(c => c.isMine);
      state.catches.push(...Array.from({length:24}, (_, i) => ({
        ...catches[i % catches.length], id:'perf-' + i
      })));
      const trip = state.trips[0];
      state.trips.push(...Array.from({length:24}, (_, i) => ({...trip, id:'perf-trip-' + i})));
    }""")
    seed_leaderboard(page)
    seed_map(page)
    cdp = page.context.new_cdp_session(page)
    cdp.send('Emulation.setCPUThrottlingRate', {'rate': 4})

    def report(name, frames):
        assert len(frames) >= 10, (name, frames)
        print(f'PERF {name} 4x CPU: median={median(frames):.1f} ms, >50 ms={sum(t > 50 for t in frames)}/{len(frames)}')

    def measure_scroll(name):
        frames = page.evaluate("""async () => {
          const distance = document.scrollingElement.scrollHeight - innerHeight;
          if (distance <= 0) throw new Error('Nothing to scroll');
          window.scrollTo({top:0, behavior:'instant'});
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          return new Promise(resolve => {
            const frames = [];
            let previous, started;
            function frame(now) {
              started ??= now;
              if (previous !== undefined) frames.push(now - previous);
              previous = now;
              const progress = Math.min(1, (now - started) / 1800);
              window.scrollTo({top:Math.round(progress * distance), behavior:'instant'});
              if (progress < 1) requestAnimationFrame(frame);
              else resolve(frames);
            }
            requestAnimationFrame(frame);
          });
        }""")
        assert page.evaluate('scrollY >= document.scrollingElement.scrollHeight - innerHeight - 1')
        report(name, frames)

    nav = page.locator('#bottom-nav')
    nav.locator('[data-view="my"]').click()
    my = active_view(page, 'my')
    my.get_by_role('button', name='全部記錄', exact=False).click()
    expect(my.locator('.catch-card')).to_have_count(28)
    measure_scroll('my-log')
    my.get_by_role('button', name='魚種圖鑑').click()
    measure_scroll('my-pokedex')

    nav.locator('[data-view="community"]').click()
    page.locator('#view-community').get_by_role('button', name='排行榜', exact=True).click()
    expect(active_view(page, 'leaderboard').locator('.lb-item')).to_have_count(6)
    measure_scroll('leaderboard')
    nav.locator('[data-view="home"]').click()
    wait_home(page).locator('.ui-summary-link').click()
    weather = active_view(page, 'weather')
    expect(weather.locator('.tide-card')).to_have_count(12)
    measure_scroll('tide')
    page.evaluate("window.scrollTo({top:0, behavior:'instant'})")
    weather.get_by_role('button', name='天氣', exact=True).click()
    expect(weather.locator('.weather-card')).to_have_count(12)
    measure_scroll('weather')
    nav.locator('[data-view="record"]').click()
    active_view(page, 'record')
    page.locator('#record-trip-dialog').get_by_role('button', name='取消').click()
    measure_scroll('record')
    nav.locator('[data-view="home"]').click()
    wait_home(page).get_by_role('button', name='我的行程').click()
    expect(active_view(page, 'my').locator('.my-trip-history .trip-card')).to_have_count(25)
    measure_scroll('trip-history')

    page.evaluate("state.catches = state.catches.filter(catchItem => !catchItem.id.startsWith('perf-'))")
    nav.locator('[data-view="map"]').click()
    map_canvas = active_view(page, 'map').locator('#map-canvas')
    page.wait_for_function('mapInstance && mapMarkers.length === 1')
    position = page.evaluate('mapInstance.getCenter()')
    box = map_canvas.bounding_box()
    x, y = box['x'] + box['width'] * .32, box['y'] + box['height'] * .48
    page.evaluate("""() => {
      window.rolloutDragFrames = [];
      window.rolloutDragging = true;
      let previous;
      function sample(now) {
        if (!window.rolloutDragging) return;
        if (previous !== undefined) rolloutDragFrames.push(now - previous);
        previous = now;
        requestAnimationFrame(sample);
      }
      requestAnimationFrame(sample);
    }""")
    for dx, dy in ((100, -25), (-70, 45), (85, 28)):
        page.mouse.move(x, y)
        page.mouse.down()
        page.mouse.move(x + dx, y + dy, steps=16)
        page.mouse.up()
    report('map-drag', page.evaluate('window.rolloutDragging = false; rolloutDragFrames'))
    assert position != page.evaluate('mapInstance.getCenter()')
    cdp.send('Emulation.setCPUThrottlingRate', {'rate': 1})
    cdp.detach()
    assert not check['errors'] and not check['supabase'], check
    page.context.close()


if __name__ == '__main__':
    with baseline_files() as before, serve(before) as before_origin, serve(Path(os.getenv('APPV218_ROOT', str(ROOT)))) as origin, sync_playwright() as p:
        browser = p.chromium.launch()
        for size in SIZES:
            home_and_my(browser, origin, size)
            guest_and_styleguide(browser, origin, size)
            compare_baseline(browser, before_origin, origin, size)
            print(f'PASS glass {size[0]}×{size[1]}')
        scrolling_performance(browser, origin)
        browser.close()
