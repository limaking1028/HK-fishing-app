"""Offline v220 Web/iOS acceptance and fixture screenshots."""
from datetime import datetime
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
import os
import re
import runpy
from threading import Thread

from playwright.sync_api import expect, sync_playwright

from ui_glass import measure_glass_contrast, open_my_settings

V219 = runpy.run_path(str(Path(__file__).with_name('app-v219-ui.playwright.py')))
V218 = V219['V218']
P2 = V218['P2']
ACTIVE_VIEW = V219['ACTIVE_VIEW']
APP_ROOT = V218['APP_ROOT']
SHOTS = os.getenv('APPV220_SHOTS')
ROUTES = ('home', 'my', 'record', 'trips', 'leaderboard', 'map', 'weather', 'shops')
PHOTO_URL = 'https://v220-fixture.invalid/catch.webp'


def capture(page, name, *, all_sizes=False):
    if not SHOTS or (not all_sizes and page.viewport_size['width'] != 390):
        return
    expect(page.locator('#toast.show')).to_have_count(0)
    page.evaluate('document.fonts.ready.then(() => true)')
    size = page.viewport_size
    folder = Path(SHOTS)
    folder.mkdir(parents=True, exist_ok=True)
    page.screenshot(path=folder / f'{name}-{size["width"]}x{size["height"]}.jpg',
                    type='jpeg', quality=91, animations='disabled', scale='css')


def set_time(page, time):
    page.clock.set_fixed_time(datetime.fromisoformat(f'2026-11-27T{time}:00-08:00'))
    page.evaluate("document.dispatchEvent(new Event('visibilitychange'))")


def assert_scene(element, sky, *, pseudo=None, leaderboard=False):
    image, size, position, color = element.evaluate("""(el, pseudo) => {
      const style = getComputedStyle(el, pseudo);
      return [style.backgroundImage, style.backgroundSize, style.backgroundPosition, style.backgroundColor];
    }""", pseudo)
    assert f'leaderboard-{sky}.webp' in image
    assert 'record-hero.webp' not in image
    assert all(re.fullmatch(r'(?:100%|480px) auto', value) for value in size.split(', ')), size
    assert all(value in ('50% 0%', 'center top') for value in position.split(', ')), position
    assert color == {'day': 'rgb(0, 41, 54)', 'night': 'rgb(1, 33, 52)'}[sky], color
    # Day uses the top shade. Night always uses the bottom fade and keeps the
    # original shade on routes outside the leaderboard.
    assert image.count('linear-gradient') == (2 if sky == 'night' and not leaderboard else 1), image
    if sky == 'night':
        assert re.search(r'transparent|rgba\(0, 0, 0, 0\)', image) and 'rgb(1, 33, 52)' in image, image


def check_backgrounds(page):
    nav = page.locator('#bottom-nav')
    app = page.locator('#app')
    for time, sky in (('10:00', 'day'), ('20:00', 'night')):
        set_time(page, time)
        for route in ROUTES:
            page.evaluate('switchView', route)
            view = ACTIVE_VIEW(page, route)
            expect(app).to_have_attribute('data-lb-sky', sky)
            if route == 'shops':
                image, size = app.evaluate("el => {const style = getComputedStyle(el, '::before'); return [style.backgroundImage, style.backgroundSize];}")
                assert 'merchant-bg.webp' in image and 'cover' in size, (image, size)
            else:
                assert_scene(app, sky, pseudo='::before', leaderboard=route == 'leaderboard')
            if route == 'home':
                assert 'record-hero.webp' in view.locator('.ui-home-hero').evaluate(
                    'el => getComputedStyle(el).backgroundImage')
                capture(page, f'01-home-{sky}', all_sizes=True)
            if route == 'record':
                page.locator('#record-trip-dialog').get_by_role('button', name='取消').click()
                if sky == 'day':
                    capture(page, '05-record')
            if route == 'leaderboard':
                expect(view.locator('#leaderboard-promo')).to_have_css('background-image', 'none')
                capture(page, f'02-leaderboard-{sky}', all_sizes=True)
                if sky == 'day' and page.viewport_size['width'] == 390:
                    page.get_by_role('button', name='上榜條件').click()
                    rules = page.get_by_role('dialog', name='上榜條件')
                    assert rules.locator('.lb-rules').inner_text().splitlines() == V218['RULES']
                    capture(page, '10-leaderboard-rules')
                    rules.get_by_role('button', name='關閉').click()
            if sky == 'day' and route in ('my', 'trips'):
                capture(page, {'my': '03-my-catches', 'trips': '06-trips'}[route])
            if page.viewport_size['width'] == 390:
                result = measure_glass_contrast(page, f'#header-title, .my-account-bar, .my-version, #view-{route} h2')
                assert result[0] >= 4.5, (route, sky, result)
        open_my_settings(page)
        settings = page.locator('#name-modal')
        expect(settings).to_be_visible()
        assert_scene(settings, sky)
        if page.viewport_size['width'] == 390:
            result = measure_glass_contrast(page, '#name-modal .settings-bar, #name-modal .settings-inner',
                                            overlay='#name-modal', scroller='#settings-content')
            assert result[0] >= 4.5, ('settings', sky, result)
        if sky == 'day':
            capture(page, '07-settings')
        settings.get_by_role('button', name='‹ 返回').click()
        expect(settings).to_be_hidden()

    nav.locator('[data-view="home"]').click()
    for time, sky in (('05:59', 'night'), ('06:00', 'day'), ('17:59', 'day'), ('18:00', 'night')):
        set_time(page, time)
        ACTIVE_VIEW(page, 'home')
        assert_scene(app, sky, pseudo='::before')
    nav.locator('[data-view="my"]').click()
    assert_scene(app, 'night', pseudo='::before')


def check_stats(page):
    page.evaluate("state.mySubTab = 'log'; switchView('home')")
    page.locator('#view-home').get_by_role('button', name='我的統計').click()
    my = ACTIVE_VIEW(page, 'my')
    assert page.evaluate("typeof msProCard === 'function' && typeof openInterest === 'function'")
    for with_data in (True, False):
        if not with_data:
            page.evaluate('state.catches = []; state.trips = []; renderMyView()')
            expect(my.locator('.ms-empty')).to_be_visible()
        else:
            expect(my.locator('.ms-fish-area')).to_be_visible()
            page.evaluate('window.scrollTo(0, document.scrollingElement.scrollHeight)')
            capture(page, '04-my-stats')
        expect(my.locator('details.ms-pro')).to_have_count(0)
        expect(my).not_to_contain_text('進階分析')
        expect(my.get_by_role('button', name='我有興趣')).to_have_count(0)


def check_advanced_switch(browser, origin):
    original = (APP_ROOT / 'index.html').read_text()
    off = 'const SHOW_ADVANCED_ANALYSIS = false;'
    assert original.count(off) == 1
    enabled = original.replace(off, 'const SHOW_ADVANCED_ANALYSIS = true;')

    def configure(page):
        V218['configure_ios'](page)
        page.route(origin + '/index.html', lambda route: route.fulfill(body=enabled, content_type='text/html'))

    page, check = P2['make_page'](browser, origin, (390, 844), configure=configure)
    ACTIVE_VIEW(page, 'home')
    for with_data in (True, False):
        if not with_data:
            page.evaluate('state.catches = []; state.trips = []; renderMyView()')
        else:
            page.locator('#view-home').get_by_role('button', name='我的統計').click()
        my = ACTIVE_VIEW(page, 'my')
        # Startup refreshes can replace this details element after entering Stats.
        page.wait_for_timeout(2000)
        pro = my.locator('details.ms-pro')
        interest = pro.get_by_role('button', name='我有興趣')
        expect(pro).to_be_visible()
        expect(interest).to_be_hidden()
        pro.locator('summary').click()
        interest.evaluate("el => el.scrollIntoView({block:'center'})")
        interest.click()
        expect(page.get_by_role('dialog', name='進階分析興趣登記')).to_be_visible()
        page.locator('#interest-modal .modal-close').click()
    assert not check['errors'] and not check['supabase']
    page.close()


def check_picker_returns(page):
    nav = page.locator('#bottom-nav')
    nav.locator('[data-view="record"]').click()
    dialog = page.locator('#record-trip-dialog')
    dialog.get_by_role('button', name='開啟行程').click()
    trips = ACTIVE_VIEW(page, 'trips')
    expect(trips.locator('#trip-gps-btn')).to_be_visible()
    trips.get_by_role('button', name='取消').click()
    record = ACTIVE_VIEW(page, 'record')
    expect(dialog).to_be_hidden()
    expect(page.get_by_text('準備好去釣魚？', exact=True)).to_have_count(0)
    assert page.evaluate("""!state.tripPicking && !state.tripPickingFromHome &&
        !state.tripPickingFromRecord && !state.skipRecordTripDialogOnce""")
    capture(page, '11-record-after-cancel')
    record.locator('.catch-weight-later > summary').click()
    record.locator('#catch-weight').fill('0.65')
    expect(record.locator('#catch-weight')).to_have_value('0.65')

    nav.locator('[data-view="my"]').click()
    nav.locator('[data-view="record"]').click()
    expect(dialog).to_be_visible()
    dialog.get_by_role('button', name='取消').click()
    page.evaluate("switchView('my'); recordFirstFish()")
    expect(trips.locator('#trip-gps-btn')).to_be_visible()
    trips.get_by_role('button', name='取消').click()
    ACTIVE_VIEW(page, 'my')


def check_reviews(page):
    page.evaluate("""() => {
      const trip = { id:'review-trip', spot:'示範行程', userId:state.user.id,
        startedAt:new Date(Date.now() - 2 * 3600000).toISOString(),
        endedAt:new Date(Date.now() - 3600000).toISOString() };
      const shared = { tripId:trip.id, userId:trip.userId, isMine:true, date:'2026-11-27',
        time:'10:00', createdAt:trip.startedAt, eligible:true };
      state.trips = [trip];
      state.catches = [
        {...shared, id:'review-incomplete', species:'泥鯭', weight:null},
        {...shared, id:'review-pending', species:'黑鱲', weight:0.65, proofPath:'fixture.jpg'},
        {...shared, id:'review-rejected', species:'火點', weight:0.3, proofPath:'fixture.jpg',
          eligible:false, eligibleReason:'admin_excluded'},
      ];
      openMyTrips();
      openTripDetail(trip.id);
    }""")
    trips = ACTIVE_VIEW(page, 'trips')
    incomplete = trips.locator('[data-supplement-id="review-incomplete"]')
    expect(incomplete.locator('.supplement-action')).to_have_text('補資料')
    expect(incomplete.locator('.supplement-time')).to_contain_text('補資料剩')
    for key, label in (('pending', '等待審核'), ('rejected', '審核未通過')):
        row = trips.locator('div.trip-catch-mini').filter(has=page.locator(f'[data-status="{key}"]'))
        expect(row.locator('.catch-review-status')).to_have_text(label)
        expect(trips.locator(f'[data-supplement-id="review-{key}"]')).to_have_count(0)
        expect(row.locator('.supplement-time, .supplement-action, .supplement-edit')).to_have_count(0)
    expect(trips.locator('[data-status="approved"]')).to_have_count(0)
    if page.viewport_size['width'] == 390:
        result = measure_glass_contrast(page, '#view-trips .catch-review-status', whole_view=True)
        assert result[0] >= 4.5, result
    V219['scroll_to'](page, incomplete)
    capture(page, '08-trip-catch-reviews')
    page.evaluate("""() => {
      state.catches[1].eligible = false;
      state.catches[1].eligibleReason = 'photo_not_fresh';
      renderTripsView();
    }""")
    reopened = trips.locator('button[data-supplement-id="review-pending"]')
    expect(reopened.locator('.catch-review-status')).to_have_count(0)
    expect(reopened.locator('.catch-not-ranked')).to_have_text('不計排行榜')
    expect(reopened.locator('.supplement-edit')).to_have_text('修改')
    expect(reopened.locator('.supplement-missing, .supplement-time')).to_have_count(0)


def check_home_catches(page):
    page.route(PHOTO_URL, lambda route: route.fulfill(path=APP_ROOT / 'photos/黑鱲.webp'))
    page.evaluate("""photo => {
      const base = {isMine:true, userId:state.user.id, date:'2026-11-27', spot:'絕密示範釣點', weight:0.6};
      state.catches = [
        {...base, id:'preview-photo', species:'黑鱲', time:'11:00', photoUrl:photo},
        {...base, id:'preview-no-photo', species:'泥鯭', time:'10:00', photoUrl:null},
        {...base, id:'preview-insecure', species:'火點', time:'09:00', photoUrl:'http://v220-fixture.invalid/catch.webp'},
        {...base, id:'preview-older', species:'石狗公', time:'08:00'},
        {...base, id:'preview-other', species:'其他用家', time:'12:00', isMine:false, photoUrl:photo},
        {...base, id:'preview-demo', species:'示範魚獲', time:'12:00', isDemo:true, photoUrl:photo},
      ];
      state.mySubTab = 'pokedex';
      state.myFilter = 'month';
      state.ui.expandedSections.allRecords = false;
      switchView('home');
    }""", PHOTO_URL)
    home = ACTIVE_VIEW(page, 'home')
    cards = home.locator('.ui-home-catch')
    more = home.get_by_role('button', name='更多', exact=True)
    expect(cards.locator('strong')).to_have_text(['黑鱲', '泥鯭', '火點'])
    boxes = [item.bounding_box() for item in [*cards.all(), more]]
    assert all(box['y'] == boxes[0]['y'] and box['height'] == boxes[0]['height'] for box in boxes)
    assert boxes[-1]['x'] > boxes[-2]['x'] and boxes[-1]['width'] < boxes[-2]['width']
    more.scroll_into_view_if_needed()
    result = measure_glass_contrast(page, '#view-home .ui-home-more', whole_view=True)
    assert result[0] >= 4.5, result
    capture(page, '12-home-more-tile')

    preview = page.get_by_role('dialog', name='魚獲相片預覽')
    card = cards.first
    card.click()
    expect(preview).to_be_visible()
    expect(preview.locator('strong')).to_have_text('黑鱲')
    expect(preview.locator('time')).to_have_text('2026/11/27')
    photo = preview.get_by_role('img', name='黑鱲')
    expect(photo).to_have_css('object-fit', 'contain')
    page.wait_for_function("document.querySelector('#catch-preview img').naturalWidth > 0")
    expect(preview).not_to_contain_text('絕密示範釣點')
    expect(preview.locator('figcaption')).not_to_contain_text('斤')
    expect(preview.get_by_role('button', name='關閉')).to_be_focused()
    assert page.evaluate("getComputedStyle(document.documentElement).overflow === 'hidden'")
    capture(page, '13-home-catch-preview')
    photo.click()
    expect(preview).to_be_visible()
    preview.click(position={'x': 3, 'y': 3})
    expect(preview).to_be_hidden()
    expect(card).to_be_focused()
    card.click()
    preview.evaluate("""el => {
      const touch = y => new Touch({identifier:1, target:el, clientX:170, clientY:y});
      el.dispatchEvent(new TouchEvent('touchstart', {touches:[touch(210)]}));
      el.dispatchEvent(new TouchEvent('touchend', {changedTouches:[touch(295)]}));
    }""")
    expect(preview).to_be_hidden()
    card.click()
    page.keyboard.press('Escape')
    expect(preview).to_be_hidden()
    card.click()
    preview.get_by_role('button', name='關閉').click()
    expect(preview).to_be_hidden()
    for extra in cards.all()[1:]:
        extra.click()
        expect(preview).to_be_hidden()
        ACTIVE_VIEW(page, 'home')

    more.click()
    my = ACTIVE_VIEW(page, 'my')
    section = my.locator('#my-all-records')
    heading = section.get_by_role('button', name='全部記錄', exact=False)
    expect(heading).to_have_attribute('aria-expanded', 'true')
    expect(my.get_by_role('button', name='魚獲記錄', exact=True)).to_have_attribute('aria-pressed', 'true')
    assert page.evaluate("state.mySubTab === 'log' && state.myFilter === 'all'")
    page.wait_for_function("""() => {
      const heading = document.querySelector('#my-all-records .collapsible-header').getBoundingClientRect();
      return heading.top >= document.getElementById('header').getBoundingClientRect().bottom &&
        heading.bottom <= innerHeight;
    }""")
    capture(page, '14-my-all-records')
    page.evaluate("state.catches = state.catches.slice(0, 1); switchView('home')")
    expect(cards).to_have_count(1)
    expect(more).to_have_css('grid-column-start', '4')
    page.evaluate('state.catches = []; renderHomeView()')
    expect(more).to_have_count(0)


def main():
    handler = partial(P2['QuietHandler'], directory=APP_ROOT)
    with ThreadingHTTPServer(('127.0.0.1', 0), handler) as server, sync_playwright() as p:
        Thread(target=server.serve_forever, daemon=True).start()
        origin = f'http://127.0.0.1:{server.server_port}'
        browser = p.chromium.launch()
        check_advanced_switch(browser, origin)
        print('PASS advanced analysis re-enabled with the same form in a fixture copy')
        for size in ((360, 740), (390, 844), (430, 932)):
            page, check = P2['make_page'](browser, origin, size, timezone='America/Los_Angeles',
                                         configure=V218['configure_ios'])
            page.emulate_media(reduced_motion='reduce')
            ACTIVE_VIEW(page, 'home')
            check_backgrounds(page)
            if size[0] != 430:
                check_stats(page)
                page.evaluate(V218['STORE'])
                check_picker_returns(page)
                check_reviews(page)
                check_home_catches(page)
            assert not check['errors'] and not check['supabase'], (check['errors'], check['supabase'])
            print(f'PASS {size[0]}×{size[1]} v220 fixtures')
            page.close()
        browser.close()


if __name__ == '__main__':
    main()
