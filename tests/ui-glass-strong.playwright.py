"""Strong glass pilot, captured against the phase-three PR's original head with offline fixtures."""
from contextlib import contextmanager
from datetime import datetime
from functools import partial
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

from ui_glass import measure_glass_contrast, viewport_blurs

ROOT = Path(__file__).resolve().parents[1]
BASELINE = '3d270428043ab8a9eec20de22843d0d626ce31cd'
P2 = runpy.run_path(str(Path(__file__).with_name('ui-p2.playwright.py')))
make_page = P2['make_page']
active_view = P2['active_view']
SIZES = ((390, 844), (360, 740))
SHOTS = os.getenv('UI_GLASS_SHOTS')
TILES = os.getenv('UI_GLASS_MAP_TILES') or os.getenv('UI_P2_MAP_TILES')
if TILES:
    os.environ['UI_P2_MAP_TILES'] = TILES

CHROME = '#header-title, #header .header-settings, #bottom-nav .nav-label'
HOME_TEXT = CHROME + ', #view-home .ui-home-hero, #view-home .ui-glass-card, #view-home .ui-home-heading'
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


def frosted_surface(surface, *, pseudo=None, fallback=False):
    style = surface.evaluate("""(el, pseudo) => {
      const style = getComputedStyle(el, pseudo);
      return {filter:style.backdropFilter || style.webkitBackdropFilter, background:style.backgroundColor};
    }""", pseudo)
    if fallback:
        assert style == {'filter': 'none', 'background': 'rgb(8, 38, 56)'}, style
    else:
        blur = re.search(r'blur\(([\d.]+)px\)', style['filter'])
        channels = tuple(map(float, re.findall(r'[\d.]+', style['background'])))
        assert blur and float(blur[1]) >= 14, style
        assert len(channels) == 4 and channels[3] <= .5, style


def verify_theme(page, view):
    expect(page.locator('html')).to_have_class(THEME)
    expect(view).to_have_css('animation-name', 'none')
    page.wait_for_function("""() => {
      const app = document.getElementById('app'), photo = getComputedStyle(app, '::before');
      const main = getComputedStyle(document.getElementById('main'));
      return photo.position === 'fixed' && photo.backgroundImage.includes('record-hero.webp') &&
        photo.backgroundSize.includes('cover') && getComputedStyle(app).backgroundColor === 'rgba(0, 0, 0, 0)' &&
        main.backgroundColor === 'rgba(0, 0, 0, 0)' && main.backgroundImage === 'none';
    }""")
    assert page.evaluate('document.documentElement.scrollWidth === document.documentElement.clientWidth')
    assert view.evaluate('el => el.scrollWidth <= el.clientWidth + 1')


def check_blur_budget(page, mode, size):
    offset = page.evaluate('scrollY')
    scroll_end = page.evaluate('Math.max(0, document.scrollingElement.scrollHeight - innerHeight)')
    broad = []
    for y in sorted({0, *range(0, scroll_end, 320), scroll_end}):
        page.evaluate("y => window.scrollTo({top:y, behavior:'instant'})", y)
        broad.append(viewport_blurs(page))
    page.evaluate("y => window.scrollTo({top:y, behavior:'instant'})", offset)
    maximum = max(broad, key=len)
    assert len(maximum) <= 8, (mode, maximum)
    print(f'BLUR {size[0]} {mode}: top={len(broad[0])}, peak={len(maximum)}')


def check_contrast(page, size, name, selectors):
    ratio, element, label = measure_glass_contrast(page, selectors, whole_view=True)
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


def wait_home(page, *, reading='晴'):
    home = active_view(page, 'home')
    expect(home.locator('#home-summary [data-reading="temp"]')).to_have_text('24.2 °C')
    expect(home.locator('.ui-home-condition')).to_have_text(reading)
    page.evaluate('tidesLib.ready')
    return home


def home_and_my(browser, origin, size):
    page, check = make_page(browser, origin, size)
    page.emulate_media(reduced_motion='reduce')
    home = wait_home(page)
    verify_theme(page, home)
    verify_home_size(home)
    frosted_surface(home.locator('.ui-home-hero'), pseudo='::before')
    for selector in ('#header', '#bottom-nav', '#home-summary', '.ui-entry-tile'):
        frosted_surface(page.locator(selector).first)
    check_blur_budget(page, 'home', size)
    check_contrast(page, size, 'home', HOME_TEXT)
    screenshot(page, 'home-day', show_above_nav=home.locator('.ui-home-catch').last)

    page.clock.set_fixed_time(datetime.fromisoformat('2026-11-15T21:30:00+08:00'))
    page.evaluate('renderHomeView()')
    wait_home(page, reading='天晴（夜間）')
    check_blur_budget(page, 'home-night', size)
    check_contrast(page, size, 'home-night', HOME_TEXT)
    screenshot(page, 'home-night')

    page.clock.set_fixed_time(datetime.fromisoformat('2026-11-16T11:30:00+08:00'))
    page.evaluate('renderHomeView()')
    wait_home(page)
    page.evaluate("""() => {
      sessionStorage.setItem('hkf-split-dismissed', '1');
      state.founderNo = 1;
      state.founderRemaining = 98;
    }""")
    nav_my = page.locator('#bottom-nav [data-view="my"]')
    nav_my.click()
    my = active_view(page, 'my')
    tabs = my.locator('.my-sub-tabs [type="button"]')
    expect(my.locator('.my-founder-slot .founder-badge')).to_be_visible()
    verify_theme(page, my)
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

    tabs.nth(2).click()
    page.evaluate('window.scrollTo(0, 0)')
    expect(my.locator('.ms-kpi').first).to_be_visible()
    frosted_surface(my.locator('.ms-fish-area .ms-card').first)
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
    for selector in ('#header', '#bottom-nav', '#home-summary', '.ui-entry-tile', '.ui-home-catch'):
        frosted_surface(page.locator(selector).first, fallback=True)
    frosted_surface(home.locator('.ui-home-hero'), pseudo='::before', fallback=True)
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


def other_views(browser, origin, *, baseline):
    page, check = make_page(browser, origin, (390, 844))
    page.emulate_media(reduced_motion='reduce')
    images = {}
    home = wait_home(page)

    page.locator('.header-settings').click()
    expect(page.get_by_role('heading', name='設定')).to_be_focused()
    # Settings covers the current route without navigating. Its modal state pauses the glass.
    assert page.evaluate("""getComputedStyle(document.getElementById('app'), '::before').content === 'none' &&
      getComputedStyle(document.getElementById('header')).backdropFilter === 'none'""")
    assert len(viewport_blurs(page)) <= 3
    images['settings'] = screenshot(page)
    page.locator('#name-modal button.settings-back').click()
    expect(page.locator('#name-modal')).to_be_hidden()
    if not baseline:
        expect(page.locator('html')).to_have_class(THEME)

    home.locator('.ui-summary-link').click()
    weather = active_view(page, 'weather')
    expect(weather.locator('.tide-explorer[data-source="hourly"]')).to_have_count(12)
    expect(page.locator('html')).not_to_have_class(THEME)
    assert len(viewport_blurs(page)) <= 3
    images['tide'] = screenshot(page)
    weather.get_by_role('button', name='天氣', exact=True).click()
    expect(weather.locator('.weather-card')).to_have_count(12)
    expect(weather.locator('.weather-card-score-val').first).to_have_text('95')
    images['weather'] = screenshot(page)
    weather.get_by_role('button', name='‹ 返回').click()

    wait_home(page).locator('.ui-home-hero').click()
    trips = active_view(page, 'trips')
    expect(trips.locator('.start-trip-btn')).to_be_visible()
    expect(page.locator('html')).not_to_have_class(THEME)
    assert len(viewport_blurs(page)) <= 3
    images['trips'] = screenshot(page)

    for route in ('leaderboard', 'record', 'map'):
        if route == 'map' and TILES:
            page.evaluate("""() => {
              L.Map.mergeOptions({fadeAnimation:false});
              const tileLayer = L.tileLayer;
              L.tileLayer = (_, options) => tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',
                {...options, attribution:'© OpenStreetMap contributors'});
            }""")
        page.locator(f'#bottom-nav [data-view="{route}"]').click()
        view = active_view(page, route)
        if route == 'leaderboard':
            expect(view.locator('#leaderboard-promo .lb-promo-card')).to_be_visible()
            expect(view.locator('.lb-tabs')).to_be_visible()
        elif route == 'record':
            page.locator('#record-trip-dialog').get_by_role('button', name='取消').click()
            expect(view.locator('#species-selector .sp-card').first).to_be_visible()
        else:
            page.wait_for_function('mapMarkers.length === 1 && state.geoStatus === "denied"')
            if TILES:
                page.wait_for_function("""() => [...document.querySelectorAll('#map-canvas img.leaflet-tile-loaded')]
                  .some(tile => tile.naturalWidth)""")
        expect(page.locator('html')).not_to_have_class(THEME)
        assert len(viewport_blurs(page)) <= 3
        images[route] = screenshot(page)
    assert not check['errors'] and not check['supabase'], check
    page.close()
    return images


def compare_baseline(browser, before_origin, origin):
    before = other_views(browser, before_origin, baseline=True)
    after = other_views(browser, origin, baseline=False)
    for name, original in before.items():
        delta = ImageChops.difference(original, after[name])
        peak_channel = ImageChops.lighter(delta.getchannel('R'), ImageChops.lighter(delta.getchannel('G'), delta.getchannel('B')))
        histogram = peak_channel.histogram()
        different = sum(histogram[1:])
        significant = sum(histogram[3:])
        print(f'PIXELS {name}: {different}/{original.width * original.height} different, {significant} by >2 levels')
        assert significant <= original.width * original.height * .0005, name
    if SHOTS:
        for size in SIZES:
            pages = [make_page(browser, source, size)[0] for source in (before_origin, origin)]
            portrait = Image.new('RGB', (2 * size[0], size[1]))
            for index, page in enumerate(pages):
                page.emulate_media(reduced_motion='reduce')
                wait_home(page)
                portrait.paste(screenshot(page), (index * size[0], 0))
                page.close()
            save_shot(portrait, 'home-before-after', {'width': size[0], 'height': size[1]})


def scrolling_performance(browser, origin):
    page, check = make_page(browser, origin, (360, 740))
    wait_home(page)
    page.evaluate("""() => {
      const catches = state.catches.filter(c => c.isMine);
      state.catches.push(...Array.from({length:24}, (_, i) => ({
        ...catches[i % catches.length], id:'perf-' + i
      })));
    }""")
    page.locator('#bottom-nav [data-view="my"]').click()
    my = active_view(page, 'my')
    my.get_by_role('button', name='全部記錄', exact=False).click()
    expect(my.locator('.catch-card')).to_have_count(28)
    cdp = page.context.new_cdp_session(page)
    cdp.send('Emulation.setCPUThrottlingRate', {'rate': 4})
    for name in ('my-log', 'my-pokedex'):
        if name == 'my-pokedex':
            my.get_by_role('button', name='魚種圖鑑').click()
        frames = page.evaluate("""async () => {
          const distance = document.scrollingElement.scrollHeight - innerHeight;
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
        assert frames and page.evaluate('scrollY >= document.scrollingElement.scrollHeight - innerHeight - 1')
        print(f'PERF {name} 4x CPU: median={median(frames):.1f} ms, >50 ms={sum(t > 50 for t in frames)}/{len(frames)}')
    cdp.send('Emulation.setCPUThrottlingRate', {'rate': 1})
    cdp.detach()
    assert not check['errors'] and not check['supabase'], check
    page.close()


if __name__ == '__main__':
    with baseline_files() as before, serve(before) as before_origin, serve(ROOT) as origin, sync_playwright() as p:
        browser = p.chromium.launch()
        for size in SIZES:
            home_and_my(browser, origin, size)
            guest_and_styleguide(browser, origin, size)
            print(f'PASS glass {size[0]}×{size[1]}')
        compare_baseline(browser, before_origin, origin)
        scrolling_performance(browser, origin)
        browser.close()
