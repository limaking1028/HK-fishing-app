"""Offline v219 Web/iOS UI acceptance and optional 390×844 fixture screenshots."""
from datetime import datetime
from functools import partial
from http.server import ThreadingHTTPServer
from io import BytesIO
import os
from pathlib import Path
import re
import runpy
from threading import Thread

from PIL import Image, ImageChops
from playwright.sync_api import expect, sync_playwright

from ui_glass import measure_glass_contrast


V218 = runpy.run_path(str(Path(__file__).with_name('app-v218-post-trip.playwright.py')))
P2 = V218['P2']
ACTIVE_VIEW = V218['ACTIVE_VIEW']
SHOTS = os.getenv('APPV219_SHOTS')
STATS = [
    ('06', '泥鯭', '示範釣點甲', 2),
    ('07', '黑鱲', '示範釣點乙', 5),
    ('09', '火點', '示範釣點丙', 3),
    ('11', '石狗公', '示範釣點丁', 7),
]


def scroll_to(page, target):
    target.evaluate("""el => window.scrollBy(0,
      el.getBoundingClientRect().top - document.getElementById('header').getBoundingClientRect().bottom - 12)""")


def screenshot(page, name, target=None):
    if not SHOTS or page.viewport_size['width'] != 390:
        return
    expect(page.locator('#toast.show')).to_have_count(0)
    if target:
        scroll_to(page, target)
    page.evaluate('document.fonts.ready.then(() => true)')
    folder = Path(SHOTS)
    folder.mkdir(parents=True, exist_ok=True)
    page.screenshot(path=folder / f'{name}-390x844.jpg', type='jpeg', quality=92, animations='disabled', scale='css')


def home_and_leaderboard(page):
    home = ACTIVE_VIEW(page, 'home')
    hero = home.locator('.ui-home-hero')
    quick = hero.get_by_role('button', name='快速釣魚，直接開始 GPS 定位')
    hero_box, quick_box = hero.bounding_box(), quick.bounding_box()
    assert quick_box['width'] <= hero_box['width'] - 40 and quick_box['height'] >= 76
    expect(quick).to_have_css('background-image', re.compile(r'rgba\('))
    expect(quick).not_to_have_css('text-shadow', 'none')
    expect(hero).to_have_css('background-position', '50% 50%, 59% 100%')
    expect(hero).to_have_css('background-image', re.compile('record-hero.webp'))
    assert measure_glass_contrast(page, '#view-home .ui-quick-action')[0] >= 4.5
    screenshot(page, '01-home')

    quick.click()
    trips = ACTIVE_VIEW(page, 'trips')
    expect(trips.locator('#trip-gps-btn')).to_be_visible()
    trips.get_by_role('button', name='取消').click()
    ACTIVE_VIEW(page, 'home')
    expect(page.get_by_text('準備好去釣魚？', exact=True)).to_be_hidden()
    assert page.evaluate('!state.tripPicking && !state.tripPickingFromHome')
    screenshot(page, '02-gps-cancel-home')

    # The ordinary trip tab keeps the start page and its own cancel behavior.
    page.evaluate('goToTripsHome()')
    trips.get_by_role('button', name='開始行程').click()
    expect(trips.locator('#trip-gps-btn')).to_be_visible()
    trips.get_by_role('button', name='取消').click()
    expect(trips.get_by_text('準備好去釣魚？', exact=True)).to_be_visible()

    page.clock.set_fixed_time(datetime.fromisoformat('2026-11-27T10:00:00-08:00'))
    page.locator('#bottom-nav [data-view="community"]').click()
    page.locator('#view-community').get_by_role('button', name='排行榜', exact=True).click()
    lb = ACTIVE_VIEW(page, 'leaderboard')
    window = page.locator('#app')
    for hour, sky, shot in (
        (10, 'day', '03-leaderboard-day'),
        (20, 'night', '04-leaderboard-night'),
        (5, 'night', None),
        (6, 'day', None),
        (17, 'day', None),
        (18, 'night', None),
    ):
        page.clock.set_fixed_time(datetime.fromisoformat(f'2026-11-27T{hour:02}:00:00-08:00'))
        page.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
        expect(window).to_have_attribute('data-lb-sky', sky)
        image = window.evaluate("el => getComputedStyle(el, '::before').backgroundImage")
        assert f'leaderboard-{sky}.webp' in image and image.count('linear-gradient') == 1
        if sky == 'night':
            assert 'rgb(1, 33, 52)' in image, image
        expect(lb.locator('#leaderboard-promo .lb-promo-card')).to_be_visible()
        expect(lb.locator('#leaderboard-promo')).to_have_css('background-image', 'none')
        if shot:
            assert measure_glass_contrast(page, '#header-title, .my-account-bar, .my-version, #lb-my-rank .login-link')[0] >= 4.5
            screenshot(page, shot)
    page.locator('#bottom-nav [data-view="home"]').click()
    ACTIVE_VIEW(page, 'home')
    expect(window).to_have_attribute('data-lb-sky', 'night')
    assert window.evaluate("""el => {
      const scene = getComputedStyle(el, '::before');
      return scene.backgroundImage.includes('leaderboard-night.webp') &&
        scene.backgroundSize.split(', ').every(size => size === '100% auto') &&
        scene.backgroundPosition.split(', ').every(position => position === '50% 0%');
    }""")


def stats(page):
    page.evaluate("""groups => {
      state.catches = groups.flatMap(([month, species, spot, count], group) =>
        Array.from({length:count}, (_, i) => ({
          id: 'stats-' + group + '-' + i, userId: state.user.id, isMine: true,
          species, spot, weight: 0.4 + i * 0.1, date: '2026-' + month + '-07', time: '08:00'
        })));
      state.trips = [{
        id:'stats-trip', userId:state.user.id, spot:'示範釣點丁', catchCount:7,
        startedAt:'2026-11-07T00:00:00Z', endedAt:'2026-11-07T01:00:00Z'
      }];
    }""", STATS)
    page.locator('#view-home').get_by_role('button', name='我的統計').click()
    my = ACTIVE_VIEW(page, 'my')
    area = my.locator('.ms-fish-area')
    canvas = area.locator('.stats-fish')
    options = canvas.evaluate("""el => {
      const init = initPixelFish;
      const found = [];
      window.initPixelFish = (canvas, options) => {
        found.push(options.shapes);
        return init(canvas, options);
      };
      renderMyView();
      window.initPixelFish = init;
      return found;
    }""")
    assert options == [[5, 6]]
    expect(area.locator(':scope > .ms-card')).to_have_count(2)
    for card in area.locator(':scope > .ms-card').all():
        expect(card).to_have_css('backdrop-filter', 'blur(1.5px)')
        alpha = float(card.evaluate("el => getComputedStyle(el).backgroundColor.split(', ').at(-1).split(')')[0]"))
        assert 0 < alpha < .5
    expect(area.locator('.ms-col em')).to_have_text(['9月', '10月', '11月'])
    expect(area.locator('.ms-col i')).to_have_text(['3', '0', '7'])
    for heading, names in (
        ('收穫最多嘅釣點', ['示範釣點丁', '示範釣點乙', '示範釣點丙']),
        ('最常釣到嘅魚種', ['石狗公', '黑鱲', '火點']),
    ):
        section = my.locator('.ms-card').filter(has=page.get_by_role('heading', name=heading))
        expect(section.locator('p.ms-sub')).to_have_count(0)
        expect(section.locator('.ms-row')).to_have_count(3)
        for row, name in zip(section.locator('.ms-name').all(), names):
            expect(row).to_contain_text(name)
    expect(my.locator('details.ms-pro')).to_have_count(0)
    expect(my).not_to_contain_text('進階分析')
    expect(my.get_by_role('button', name='我有興趣')).to_have_count(0)

    # Compare the rendered card pixels with the fish visible and hidden.
    scroll_to(page, area)
    page.wait_for_function("""() => {
      const el = document.querySelector('.stats-fish');
      return el.getContext('2d').getImageData(0, 0, el.width, el.height).data.some(value => value > 0);
    }""")
    card = area.locator('.ms-card').first
    visible = Image.open(BytesIO(card.screenshot(scale='css'))).convert('RGB')
    canvas.evaluate("el => el.style.visibility = 'hidden'")
    hidden = Image.open(BytesIO(card.screenshot(scale='css'))).convert('RGB')
    canvas.evaluate("el => el.style.visibility = ''")
    assert ImageChops.difference(visible, hidden).getbbox(), 'No fish pixels were visible through the card'
    screenshot(page, '05-stats-glass-and-months', area)
    screenshot(page, '06-stats-top-three', my.locator('.ms-card').filter(
        has=page.get_by_role('heading', name='收穫最多嘅釣點')))
    page.evaluate("state.catches = []; state.trips = []; renderMyView()")
    expect(my.locator('.ms-empty')).to_be_visible()
    expect(my.locator('details.ms-pro')).to_have_count(0)
    expect(my).not_to_contain_text('進階分析')
    expect(my.get_by_role('button', name='我有興趣')).to_have_count(0)
    page.locator('#bottom-nav [data-view="home"]').click()


def record_and_trip(page):
    page.locator('#view-home .ui-quick-action').click()
    trips = ACTIVE_VIEW(page, 'trips')
    trips.get_by_role('button', name='開始行程').click()
    record = ACTIVE_VIEW(page, 'record')
    uploads = record.locator('.record-photos')
    photo, proof = [uploads.locator('#' + name + '-upload') for name in ('catch', 'proof')]
    labels = uploads.locator('.form-label')
    for upload, label, color in zip((photo, proof), labels.all(), ('rgb(182, 244, 248)', 'rgb(129, 184, 197)')):
        assert upload.bounding_box()['width'] <= label.bounding_box()['width'] - 20
        assert upload.bounding_box()['height'] >= 64
        expect(upload).to_have_css('border-top-color', color)
        expect(upload).to_have_css('border-top-style', 'dashed')
    screenshot(page, '07-record-uploads')
    defaults = record.locator('.catch-defaults')
    notes = defaults.locator('#catch-notes')
    expect(notes).to_be_hidden()
    screenshot(page, '08-record-notes-collapsed', defaults)
    defaults.locator('summary').first.click()
    expect(notes).to_be_visible()
    notes.fill('示範備註')
    screenshot(page, '09-record-notes-expanded', defaults)
    defaults.locator('summary').first.click()

    record.locator('.sp-card[data-species="泥鯭"]').first.click()
    record.get_by_role('button', name='送出魚獲記錄').click()
    card = record.locator('.success-screen')
    expect(card.get_by_text('魚獲已記錄！', exact=True)).to_be_visible()
    nxt = record.get_by_role('button', name='記錄下一條')
    whatsapp = record.get_by_role('button', name='分享連結（WhatsApp）')
    n, w = nxt.bounding_box(), whatsapp.bounding_box()
    assert n['y'] + n['height'] <= w['y'] and n['height'] == w['height'] and n['width'] == w['width']
    assert card.bounding_box()['height'] <= 72
    expect(record.locator('.success-note')).to_be_visible()
    expect(nxt).to_have_class(re.compile('btn-primary'))
    expect(nxt).to_have_css('background-image', re.compile(r'rgb\(33, 117, 74\)'))
    expect(whatsapp).to_have_class(re.compile('btn-outline'))
    expect(card).to_be_in_viewport(ratio=1)
    screenshot(page, '10-record-success')
    nxt.click()
    expect(record.locator('#catch-upload')).to_be_visible()
    page.evaluate('endTrip(true)')
    expect(trips.locator('.trip-ended-title')).to_be_visible()
    page.evaluate('openMyTrips()')
    expect(ACTIVE_VIEW(page, 'my').locator('.my-trip-history .trip-card')).to_contain_text(re.compile(r'\d\d:\d\d 補資料剩'))
    screenshot(page, '11-trip-countdown')


def main():
    handler = partial(P2['QuietHandler'], directory=V218['APP_ROOT'])
    with ThreadingHTTPServer(('127.0.0.1', 0), handler) as server, sync_playwright() as p:
        Thread(target=server.serve_forever, daemon=True).start()
        origin = f'http://127.0.0.1:{server.server_port}'
        browser = p.chromium.launch()
        for size in ((360, 740), (390, 844)):
            page, check = P2['make_page'](browser, origin, size, timezone='America/Los_Angeles',
                                         configure=V218['configure_ios'])
            page.emulate_media(reduced_motion='reduce')
            ACTIVE_VIEW(page, 'home')
            page.evaluate(V218['STORE'])
            home_and_leaderboard(page)
            stats(page)
            record_and_trip(page)
            assert not check['errors'] and not check['supabase'], (check['errors'], check['supabase'])
            print(f'PASS {size[0]}×{size[1]} v219 home, picker, day/night, stats, record and trips')
            page.close()
        browser.close()


if __name__ == '__main__':
    main()
