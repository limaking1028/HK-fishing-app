"""Offline v223 acceptance. APPV218_ROOT can select a generated native bundle."""
from datetime import datetime, timedelta
from functools import partial
from http.server import ThreadingHTTPServer
from io import BytesIO
import os
from pathlib import Path
import re
import runpy
from threading import Thread

from PIL import Image
from playwright.sync_api import expect, sync_playwright

from ui_glass import measure_glass_contrast, open_my_settings


V222 = runpy.run_path(str(Path(__file__).with_name('app-v222-ui.playwright.py')))
V218, P2 = V222['V218'], V222['P2']
ROOT = V218['APP_ROOT']
SHOTS = os.getenv('APPV223_SHOTS')
TITLES = {
    'home': '', 'record': '記錄魚獲', 'my': '我的魚獲', 'trips': '釣魚行程',
    'leaderboard': '排行榜 ⓘ', 'map': '釣點地圖', 'weather': '天氣潮汐', 'shops': '漁具店・船家',
}
LOCKED = {'pending': '等待審核', 'rejected': '審核未通過', 'approved': '已上榜'}
MISSING = {
    '重量磅相未填': '欠重量・欠磅相',
    '只欠重量': '欠重量', '只欠磅相': '欠磅相',
}
INELIGIBLE = ['只欠長度', '冇即場相', '名單外魚種']
ACTIONS = '.supplement-time, .supplement-missing, .supplement-action, .supplement-edit'
TIME = datetime.fromisoformat('2026-11-28T10:00:00+08:00')
proof = BytesIO()
Image.new('RGB', (64, 64), color='teal').save(proof, 'JPEG')
PHOTO = {'name': 'fixture.jpg', 'mimeType': 'image/jpeg', 'buffer': proof.getvalue()}


def shot(page, name, target=None):
    if not SHOTS:
        return
    if target:
        target.evaluate("el => el.scrollIntoView({block:'center', behavior:'instant'})")
    expect(page.locator('.view.active.fade-in, #toast.show')).to_have_count(0)
    path = Path(SHOTS)
    path.mkdir(parents=True, exist_ok=True)
    size = page.viewport_size
    page.screenshot(path=path / f'{name}-{size["width"]}x{size["height"]}.png',
                    animations='disabled', scale='css')


def header(page, route):
    page.evaluate("""route => {
      state.skipRecordTripDialogOnce = true;
      switchView(route);
    }""", route)
    view = P2['active_view'](page, route)
    title = page.locator('#header-title')
    expect(title).to_have_text(TITLES[route])
    expect(title).to_have_css('text-align', 'center')
    expect(page.locator('#header .header-settings, #app-version')).to_have_count(0)
    assert page.evaluate("""() => {
      const versionText = document.body.innerText.match(/v226/g) || [];
      const footer = document.querySelector('#view-my.active .my-version');
      return versionText.length === (footer ? 1 : 0);
    }""")
    return view


def headers_and_account(page):
    page.clock.set_fixed_time(TIME)
    page.evaluate("state.founderNo=223; sessionStorage.setItem('hkf-split-dismissed','1')")
    for route in TITLES:
        if route == 'map':
            seed_map = runpy.run_path(str(Path(__file__).with_name('ui-glass-strong.playwright.py')))['seed_map']
            seed_map(page)
        header(page, route)
        shot(page, 'header-' + route)
        if route == 'leaderboard':
            page.get_by_role('button', name='上榜條件').click()
            rules = page.get_by_role('dialog', name='上榜條件')
            expect(rules).to_be_visible()
            rules.get_by_role('button', name='關閉').click()
    if V218['IOS']:
        banner = page.locator('#hkf-test-banner')
        expect(banner).to_have_count(int(V218['IOS']['env'] == 'test'))
        if banner.count():
            assert banner.bounding_box()['y'] + banner.bounding_box()['height'] <= page.locator('#header').bounding_box()['y']

    my = header(page, 'my')
    for label in ('魚獲記錄', '魚種圖鑑', '我的行程', '我的統計'):
        my.get_by_role('button', name=label, exact=True).click()
        account = my.locator('.my-account-bar.ui-glass-card')
        tabs = my.locator('.my-sub-tabs')
        expect(account.locator('.my-account-name')).to_have_text(P2['PROFILE']['display_name'])
        expect(account.locator('.my-account-founder')).to_have_text('創始釣友 #223')
        assert account.bounding_box()['y'] < tabs.bounding_box()['y']
        settings_button = account.get_by_role('button', name='設定')
        assert min(settings_button.bounding_box()[key] for key in ('width', 'height')) >= 44
        footer = my.locator('.my-version')
        expect(footer).to_have_text('釣港 v226')
        assert footer.evaluate('el => el === el.parentElement.lastElementChild')
        open_my_settings(page)
        settings = page.locator('#name-modal')
        expect(settings.get_by_role('heading', name='設定')).to_be_focused()
        expect(settings.locator('#settings-version')).to_have_text('釣港 v226')
        if label == '魚種圖鑑':
            page.evaluate('history.back()')
        else:
            settings.get_by_role('button', name='‹ 返回').click()
        expect(settings).to_be_hidden()
        page.wait_for_function('!history.state?.hkfSettings')
        expect(tabs.get_by_role('button', name=label, exact=True)).to_have_attribute('aria-pressed', 'true')
        if label == '魚種圖鑑':
            expect(my.locator('.pokedex-rarity').first).to_be_visible()
        page.evaluate("""() => {
          const main = document.querySelector('#main');
          main.scrollTop = main.scrollHeight;
          window.scrollTo({top:document.scrollingElement.scrollHeight, behavior:'instant'});
        }""")
        assert footer.bounding_box()['y'] + footer.bounding_box()['height'] <= page.locator('#bottom-nav').bounding_box()['y']
        if label == '魚獲記錄':
            shot(page, 'my-account-bottom')
            page.evaluate("""() => {
              document.querySelector('#main').scrollTop = 0;
              window.scrollTo({top:0, behavior:'instant'});
            }""")
            shot(page, 'my-account-top')

    my.get_by_role('button', name='魚獲記錄', exact=True).click()
    for hour in (10, 20):
        V222['set_contrast_time'](page, hour)
        for sel in ('#header-title', '.my-account-bar', '.my-version'):
            page.locator(sel).evaluate("el => el.scrollIntoView({block:'center', behavior:'instant'})")
            score = measure_glass_contrast(page, sel)
            assert score[0] >= 4.5, (hour, score)
            print(f'PASS {hour}:00 {sel} contrast {score[0]:.2f}:1')
    print('PASS 8 headers, leaderboard rules, 4 account tabs, settings Back/history and version footer')


def fish_cards(page, size):
    page.set_viewport_size(dict(zip(('width', 'height'), size)))
    shot(page, 'record-viewport', header(page, 'record'))
    if size == (390, 844):
        V222['species'](page)
        picker = page.locator('#species-selector')
        change = picker.get_by_role('button', name='更改魚種')
        for name, label in (('泥鯭', 'common'), ('牛廣GT', 'rare'), ('其他', 'custom')):
            change.click()
            page.evaluate('name => selectSpeciesByName(name)', name)
            card = picker.locator('.sp-card-detail')
            shot(page, 'species-' + label, card)
        change.click()
        page.evaluate("selectSpeciesByName('泥鯭')")
        picker.locator('.sp-card-detail').press('ContextMenu')
        expect(picker.locator('.sp-detail-photo .sp-pin-mark')).to_be_visible()
        shot(page, 'species-pinned', picker.locator('.sp-chosen'))
        picker.locator('.sp-card-detail').press('ContextMenu')
        expect(picker.locator('.sp-detail-photo .sp-pin-mark')).to_have_count(0)
    page.evaluate("selectSpeciesByName('泥鯭')")
    card = page.locator('#species-selector .sp-card-detail')
    photo = card.locator('.sp-detail-photo').bounding_box()
    assert photo['width'] >= (115 if size[0] == 360 else 130), photo
    assert card.evaluate("""el => {
      const r = el.getBoundingClientRect(), name = el.querySelector('.sp-name');
      const gap = el.querySelector('.sp-detail-photo').getBoundingClientRect().top - name.getBoundingClientRect().bottom;
      return gap >= 8 && gap <= 10 && r.left >= 0 && r.right <= innerWidth && name.scrollWidth <= name.clientWidth;
    }""")
    if size != (390, 844):
        shot(page, 'species-common', card)
    print(f'PASS {size[0]}px fish layout, photo {photo["width"]:.2f}×{photo["height"]:.2f}')


def check_reviews(page, check, *, capture=shot, check_dialog=None):
    page.clock.set_fixed_time(TIME)
    page.evaluate(V218['STORE'])
    page.evaluate("""async () => {
      const started = new Date(Date.now() - 2 * 3600000).toISOString();
      const ended = new Date(Date.now() - 3600000).toISOString();
      const trip = {id:'v223-fixture-trip', spot:'示範釣點', user_id:state.user.id, started_at:started, ended_at:ended};
      fixtureRows.fishing_trips.push(trip);
      const base = {trip_id:trip.id, user_id:trip.user_id, date:'2026-11-28', time:'09:00',
        spot:'示範釣點', created_at:started, leaderboard_eligible:null, weight_kg:0.65, length:22,
        proof_path:trip.user_id+'/fixture.jpg'};
      fixtureRows.catches.push(
        {...base,id:'three',species:'重量磅相未填',weight_kg:null,length:null,proof_path:null,leaderboard_eligible:true},
        {...base,id:'length',species:'只欠長度',length:null,leaderboard_eligible:false,ineligible_reason:'outside_hk'},
        {...base,id:'no-photo',species:'冇即場相',proof_path:null,weight_kg:null,leaderboard_eligible:false,ineligible_reason:'no_photo'},
        {...base,id:'non-listed',species:'名單外魚種',proof_path:null,leaderboard_eligible:false,ineligible_reason:'species_not_listed'},
        {...base,id:'weight',species:'只欠重量',weight_kg:null},
        {...base,id:'proof',species:'只欠磅相',proof_path:null},
        {...base,id:'edit',species:'資料齊全'},
        {...base,id:'pending',species:'待審示範',leaderboard_eligible:true,length:null},
        {...base,id:'rejected',species:'未通過示範',leaderboard_eligible:false,ineligible_reason:'admin_excluded'},
        {...base,id:'approved',species:'已上榜示範'}
      );
      state.trips = await dbLoadTrips();
      state.catches = await dbLoadCatches();
      state.catches.find(c=>c.id==='approved').lbApproved = true;
      state.ui.expandedSections.allRecords = true;
      openMyTrips();
      openTripDetail(trip.id);
    }""")
    start = len(check['requests'])
    sheet = page.get_by_role('dialog', name='補資料')
    for view, row_selector, control_selector in (
        ('trips', '.trip-catch-mini', 'button.trip-catch-mini'),
        ('my', '#my-all-records .catch-card', 'button[data-supplement-id]'),
    ):
        if view == 'my':
            page.evaluate("state.mySubTab='log';switchView('my')")
            records = page.locator('#my-all-records')
            if records.locator('.collapsible-header').get_attribute('aria-expanded') == 'false':
                records.locator('.collapsible-header').click()
        for name, missing in MISSING.items():
            row = page.locator(row_selector).filter(has_text=name)
            action = row if view == 'trips' else row.locator(control_selector)
            expect(action).to_have_attribute('data-supplement-id', re.compile('.+'))
            expect(row.locator('.supplement-action')).to_have_text('補資料')
            expect(row.locator('.supplement-missing')).to_have_text(missing)
            expect(row.locator('.supplement-time')).to_have_text('補資料剩 4 小時 0 分')
        row = page.locator(row_selector).filter(has_text='資料齊全')
        edit = row.locator('.supplement-edit')
        expect(edit).to_have_text('修改')
        assert edit.evaluate("""el => {
          const muted = document.createElement('span');
          muted.style.color = 'var(--ui-muted)';
          el.append(muted);
          const match = getComputedStyle(el).color === getComputedStyle(muted).color;
          muted.remove();
          return match;
        }""")
        expect(row.locator('[data-urgency], .supplement-time, .supplement-action')).to_have_count(0)
        (row if view == 'trips' else edit).click()
        expect(sheet).to_be_visible()
        page.keyboard.press('Escape')
        expect(sheet).to_be_hidden()
        for name in INELIGIBLE:
            personal = page.locator(row_selector).filter(has_text=name)
            expect(personal.locator('.catch-not-ranked')).to_have_text('不計排行榜')
            expect(personal.locator('.supplement-edit')).to_have_text('修改')
            expect(personal.locator('.supplement-action, .supplement-missing, .supplement-time, [data-urgency], .catch-review-status, .verified-badge')).to_have_count(0)
            expect(personal).not_to_contain_text('未計排行榜')
            (personal if view == 'trips' else personal.locator('.supplement-edit')).click()
            expect(sheet).to_be_visible()
            if check_dialog and view == 'trips' and name == INELIGIBLE[0]:
                check_dialog(page, sheet)
            page.keyboard.press('Escape')
            expect(sheet).to_be_hidden()
        for status, label in LOCKED.items():
            mark = page.locator(row_selector).filter(has=page.locator(f'[data-status="{status}"]'))
            expect(mark.locator('.catch-review-status')).to_have_text(label)
            expect(mark.locator(ACTIONS + ', [data-supplement-id], .verified-badge')).to_have_count(0)
            assert mark.evaluate("el => el.tagName === 'DIV' && el.tabIndex === -1 && !el.hasAttribute('data-supplement-id')")
            mark.locator('.catch-review-status').click()
            expect(sheet).to_be_hidden()
        capture(page, view + '-non-ranking-edit', page.locator(row_selector).filter(has_text='只欠長度'))
        capture(page, view + '-missing-weight', page.locator(row_selector).filter(has_text='只欠重量'))
        capture(page, view + '-review-locks', page.locator(row_selector).filter(has=page.locator('[data-status="pending"]')))

    page.evaluate("""() => {
      for (const id of ['pending','rejected','approved']) {
        openCatchSupplement(id);
        if (document.getElementById('catch-supplement').open) throw Error(id + ' direct open');
        const stale = document.createElement('button');
        stale.dataset.supplementId = id;
        document.body.append(stale);
        stale.click();
        stale.remove();
        if (document.getElementById('catch-supplement').open) throw Error(id + ' stale delegated click');
      }
      for (const flag of [{isDemo:true},{imported:true},{unsynced:true},{id:'temp-fixture'}]) {
        const c = {...state.catches.find(c=>c.id==='length'),...flag};
        if (catchSupplementInfo(c).open) throw Error(JSON.stringify(flag));
      }
      const original = state.tutorial;
      state.tutorial = {on:true};
      const info = catchSupplementInfo(state.catches.find(c=>c.id==='length'));
      state.tutorial = original;
      if (info.open || info.html) throw Error('tutorial supplement');
    }""")
    page.locator('#my-all-records [data-supplement-id="edit"]').click()
    page.evaluate("state.catches.find(c=>c.id==='edit').eligible=true")
    sheet.locator('#supplement-length').fill('35')
    sheet.get_by_role('button', name='儲存').click()
    expect(sheet).to_be_hidden()
    assert page.evaluate('fixtureWrites.catches.length === 0 && fixtureWrites.photos.length === 0')
    page.evaluate("state.catches.find(c=>c.id==='edit').eligible=false")

    page.locator('#my-all-records [data-supplement-id="three"]').click()
    sheet.locator('#supplement-weight').fill('650')
    sheet.locator('#supplement-unit').select_option('g')
    sheet.locator('#supplement-proof').set_input_files(PHOTO)
    sheet.get_by_role('button', name='儲存').click()
    c = page.locator('#my-all-records .catch-card').filter(has_text='重量磅相未填')
    expect(c.locator('.catch-review-status')).to_have_text('等待審核')
    expect(c.locator(ACTIONS + ', [data-supplement-id]')).to_have_count(0)
    assert page.evaluate("""state.catches.some(c=>c.id==='three' && c.weight===0.65 && c.proofPath && !c.length)
      && fixtureWrites.catches.some(c=>c.weight_kg===0.65)
      && fixtureWrites.photos.some(p=>p.bucket==='catch-proof')""")
    expect(page.locator('#toast.show')).to_have_count(0, timeout=6000)
    capture(page, 'save-to-pending-without-length', c)

    page.clock.set_fixed_time(TIME + timedelta(hours=4, seconds=1))
    page.evaluate('refreshSupplementCountdowns()')
    expect(page.locator('#my-all-records [data-supplement-id="edit"]')).to_be_hidden()
    expect(page.locator('#my-all-records [data-supplement-id="length"]')).to_be_hidden()
    page.evaluate("openMyTrips(); openTripDetail('v223-fixture-trip')")
    expect(page.locator('#view-trips button.trip-catch-mini')).to_have_count(0)
    expired = page.locator('#view-trips .trip-catch-mini').filter(has_text='只欠長度')
    expect(expired.locator('.catch-not-ranked')).to_have_text('不計排行榜')
    expect(expired.locator(ACTIONS)).to_have_count(0)
    expect(page.get_by_text('欠長度', exact=True)).to_have_count(0)
    assert not [request for request in check['requests'][start:] if request[0] != '127.0.0.1']
    print('PASS both lists: three missing fixtures, three ineligible reasons, edit, three locked states, save-to-lock, expiry and guarded clicks/submit')


def guest(browser, origin):
    page, check = P2['make_page'](browser, origin, (390, 844), logged_in=False, configure=V218['configure_ios'])
    for route in ('my', 'record'):
        page.get_by_text('唔登入，先睇潮汐同天氣').click()
        page.locator(f'#bottom-nav [data-view="{route}"]').click()
        prompt = page.locator(f'#view-{route}.active .guest-login-prompt')
        expect(prompt).to_be_visible()
        expect(page.locator('#header .header-settings, .my-account-bar:visible')).to_have_count(0)
        if route == 'my':
            shot(page, 'guest-my-login')
        prompt.get_by_role('button', name=re.compile('登入／註冊|已有帳戶？登入')).click()
        expect(page.locator('#login-screen .login-screen')).to_be_visible()
    assert not check['errors'] and not check['supabase'], check
    page.context.close()
    print('PASS guest login via My and Record, 0 page errors and backend requests')


if __name__ == '__main__':
    with ThreadingHTTPServer(('127.0.0.1', 0), partial(P2['QuietHandler'], directory=ROOT)) as server, sync_playwright() as p:
        Thread(target=server.serve_forever, daemon=True).start()
        origin = f'http://127.0.0.1:{server.server_port}'
        browser = p.chromium.launch()
        page, check = P2['make_page'](browser, origin, (390, 844), configure=V218['configure_ios'])
        headers_and_account(page)
        for size in ((390, 844), (360, 740), (430, 932)):
            fish_cards(page, size)
        page.set_viewport_size({'width': 600, 'height': 844})
        header(page, 'my')
        page.set_viewport_size({'width': 390, 'height': 844})
        check_reviews(page, check)
        assert not check['errors'] and not check['supabase'], check
        page.context.close()
        lesson, lesson_check = P2['make_page'](browser, origin, (390, 844), with_fish=False, configure=V218['configure_ios'])
        V222['practice'](lesson, lesson_check)
        assert not lesson_check['errors'] and not lesson_check['supabase'], lesson_check
        lesson.context.close()
        guest(browser, origin)
        browser.close()
        print('PASS v223: no page errors, no backend requests, 0 GPS / nonlocal requests in tutorial')
