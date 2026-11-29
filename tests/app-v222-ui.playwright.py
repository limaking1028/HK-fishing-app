"""Offline v222 acceptance. APPV218_ROOT selects an iOS bundle."""
from datetime import datetime
from functools import partial
from http.server import ThreadingHTTPServer
import os
from pathlib import Path
import re
import runpy
from threading import Thread

from playwright.sync_api import expect, sync_playwright
from ui_glass import measure_glass_contrast

V218 = runpy.run_path(str(Path(__file__).with_name('app-v218-post-trip.playwright.py')))
P2 = V218['P2']
ROOT = V218['APP_ROOT']
SHOTS = os.getenv('APPV222_SHOTS')
BASELINE = os.getenv('APPV222_BASELINE')
DAY = '2026-11-28'
PHOTO = {'name': 'practice.svg', 'mimeType': 'image/svg+xml',
         'buffer': b'<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80"><path fill="teal" d="M0 0h120v80H0z"/></svg>'}
FISH = """{id:'temp-v222-tally', isMine:true, userId:state.user.id, tripId:'v222-ended',
  spot:'示範釣點', species:'泥鯭', date:'2026-11-28', time:'08:00', weight:0.7}"""
TRIP = """{id:'v222-ended', userId:state.user.id, spot:'示範釣點', method:'浮游磯釣', bait:'生蝦',
  startedAt:'2026-11-28T00:00:00Z', endedAt:'2026-11-28T01:00:00Z', catchCount:1}"""
SUMMARY = ('.trip-detail-title', '.trip-detail-meta', '.trip-tag', '.trip-stat-num', '.trip-stat-label',
           '.trip-count-caption')


def shot(page, name, element=None):
    if not SHOTS:
        return
    if element:
        element.evaluate("el=>el.scrollIntoView({block:'center',behavior:'instant'})")
    expect(page.locator('.view.active.fade-in, #toast.show')).to_have_count(0)
    path = Path(SHOTS)
    path.mkdir(parents=True, exist_ok=True)
    suffix = '-360' if page.viewport_size['width'] == 360 else ''
    page.screenshot(path=path / f'{name}{suffix}.png', scale='css')


def now(page, hour=10):
    page.clock.set_fixed_time(datetime.fromisoformat(f'{DAY}T{hour:02}:00:00+08:00'))
    page.evaluate("document.dispatchEvent(new Event('visibilitychange'))")


def set_contrast_time(page, hour):
    now(page, hour)
    # Let Chromium paint the new sky before sampling the composited card.
    page.wait_for_timeout(1200)


def step(page, number, selector):
    expect(page.locator('#tut-count')).to_have_text(f'{number}/7')
    expect(page.locator(selector).first).to_have_class(re.compile('tut-target'))
    expect(page.locator('.tut-target')).to_have_count(1)


def practice(page, check):
    now(page)
    page.evaluate(f"""() => {{
      state.trips = [{TRIP}];
      state.catches = [{FISH}];
      state.activeTrip = {{...state.trips[0], id:'v222-active', startedAt:new Date(Date.now()-3600000).toISOString(), endedAt:null}};
      tripsLib.saveActiveTrip(state.activeTrip);
      window.stubGeo = 0;
      navigator.geolocation.getCurrentPosition = (_, reject) => {{ stubGeo++; reject({{code:1}}); }};
      navigator.geolocation.watchPosition = navigator.geolocation.getCurrentPosition;
      window.practiceBefore = snapshotPractice();
      function snapshotPractice() {{
        return JSON.stringify([state.activeTrip, state.trips, state.catches,
          (window.HKF?.local || localStorage).getItem('hk_fishing_active_trip')]);
      }}
      window.practiceStateIsOriginal = () => practiceBefore === snapshotPractice();
      (window.HKF?.local || localStorage).removeItem('hkf-tutorial-seen');
    }}""")
    start = len(check['requests'])
    page.evaluate('maybeAutoTutorial()')
    home = P2['active_view'](page, 'home')
    quick = home.locator('.ui-quick-action')
    step(page, 1, '#view-home .ui-quick-action')
    expect(quick).to_contain_text('快速釣魚')
    assert page.evaluate('state.activeTrip === null && tutorialSeen()')
    if page.viewport_size['width'] == 390:
        shot(page, 'tutorial-active-trip')
    # The HTML is replaced while Step 1 is visible; the target must follow the new node.
    page.evaluate('renderHomeView()')
    step(page, 1, '#view-home .ui-quick-action')
    quick.click()
    step(page, 2, '#trip-method-select')
    expect(page.locator('#trip-gps-btn')).to_be_disabled()
    expect(page.locator('#trip-gps-status')).to_contain_text('教學位置')
    expect(page.locator('#toast').filter(has_text='定位未開到')).to_have_count(0)
    expect(page.locator('.gps-denied-help')).to_have_count(0)
    expect(page.locator('#trip-lat')).to_have_value('')
    page.locator('#trip-method-select').select_option(index=1)
    step(page, 3, '#trip-bait-select')
    page.locator('#trip-bait-select').select_option(index=1)
    confirm = 'button[onclick="confirmStartTrip();"]'
    step(page, 4, confirm)
    page.locator(confirm).click()
    step(page, 5, '#catch-upload')
    with page.expect_file_chooser() as canceled:
        page.locator('#catch-upload').click()
    canceled.value.set_files([])
    step(page, 5, '#catch-upload')
    with page.expect_file_chooser() as accepted:
        page.locator('#catch-upload').click()
    accepted.value.set_files(PHOTO)
    step(page, 6, '#species-selector .sp-card')
    page.locator('#species-selector .sp-card').first.click()
    submit = 'button[onclick="submitCatch()"]'
    step(page, 7, submit)
    page.locator(submit).click()
    expect(page.locator('#tut-done-note')).to_have_text('之後可以喺我的行程補重量，有磅相先計重量王者')
    page.locator('#tut-done-btn').click()
    P2['active_view'](page, 'my')
    assert page.evaluate("!tutorialOn() && stubGeo === 0 && practiceStateIsOriginal()")
    assert not [r for r in check['requests'][start:] if r[0] not in ('127.0.0.1', None)]
    page.evaluate('maybeAutoTutorial()')
    assert not page.evaluate('tutorialOn()')
    page.evaluate('replayTutorial()')
    step(page, 1, '#view-home .ui-quick-action')
    page.locator('#tut-skip').click()
    assert page.evaluate("!tutorialOn() && tutorialSeen() && practiceStateIsOriginal()")
    page.reload()
    P2['active_view'](page, 'home')
    assert page.evaluate("tutorialSeen() && !tutorialOn()")
    print('PASS practice: 7 steps, 0 GPS, 0 nonlocal requests, unchanged catches/trips/storage, flag reload and replay')


def assert_hit(page, locator):
    width, height = locator.evaluate("""el => {
      const r = el.getBoundingClientRect(), pseudo = getComputedStyle(el, '::after');
      return [r.width, Math.max(r.height, parseFloat(pseudo.height))];
    }""")
    assert min(width, height) >= 44,(width,height)
    return [round(width, 1), round(height, 1)]


def success(page, baseline=False):
    now(page)
    page.evaluate(f"""() => {{
      state.activeTrip = null;
      state.catches = [{FISH}];
      state.lastCatchId = state.catches[0].id;
      state.formSuccess = true;
      state.lastEligibility = {{eligible:false, reasons:['outside_hk']}};
      switchView('record');
    }}""")
    record = page.locator('#view-record.active')
    banner = record.locator('.success-screen')
    score = record.locator('#score-card-wrap')
    def top():
        return round(score.evaluate("el=>el.getBoundingClientRect().top - document.getElementById('view-record').getBoundingClientRect().top"),2)
    expect(score.locator('.sc-box')).to_be_visible()
    if baseline:
        return top()
    note = record.locator('.success-note')
    link = note.get_by_role('button', name='點樣先可以上榜？')
    expect(note.locator('span')).to_have_text('未計入排行榜：定位唔喺香港範圍')
    expect(note).to_have_css('color', 'rgb(255, 209, 102)')
    assert banner.bounding_box()['height'] <= 72
    height = banner.bounding_box()['height']
    assert_hit(page, link)
    for name in ('記錄下一條','分享連結（WhatsApp）','查看我的魚獲','查看排行榜'):
        expect(record.get_by_role('button',name=name,exact=True)).to_have_count(1)
    assert score.bounding_box()['y'] >= record.locator('.record-next').evaluate('el=>el.getBoundingClientRect().bottom')
    score_top = top()
    shot(page, 'success-ineligible-outofhk')
    ratios = []
    for hour in (10,20):
        set_contrast_time(page, hour)
        ratio = measure_glass_contrast(page, '.success-note-warning > span')[0]
        assert ratio >= 4.5, ratio
        ratios.append(round(ratio,2))
    sheet = page.get_by_role('dialog', name='上榜條件')
    now(page)
    for mode in ('escape','outside','button'):
        link.click()
        expect(sheet).to_be_visible()
        assert sheet.locator('.lb-rules').inner_text().splitlines() == V218['RULES']
        if mode == 'escape':
            shot(page, 'success-rules-sheet')
            page.keyboard.press('Escape')
        elif mode == 'outside':
            sheet.click(position={'x':2,'y':2})
        else:
            sheet.get_by_role('button',name='關閉').click()
        expect(sheet).to_be_hidden()
        expect(link).to_be_focused()
    page.evaluate("state.lastEligibility.reasons.push('no_gps'); renderRecordView()")
    expect(note).to_contain_text('定位唔喺香港範圍、冇 GPS 定位')
    page.evaluate("state.lastEligibility.reasons=['no_gps']; renderRecordView()")
    shot(page, 'success-nogps')
    for source, caption in (("{eligible:true}", '符合上榜條件，已加入排行榜'),
                            ("null", '你嘅紀錄已加入個人歷史')):
        page.evaluate(f'state.lastEligibility={source}; renderRecordView()')
        expect(note).to_have_text(caption)
        expect(link).to_have_count(0)
        assert note.evaluate("el=>getComputedStyle(el).color") != 'rgb(255, 209, 102)'
        if source != 'null':
            shot(page, 'success-eligible')
    page.emulate_media(reduced_motion='reduce')
    expect(banner.locator('.success-circle')).to_have_css('animation-name','none')
    page.emulate_media(reduced_motion='no-preference')
    print(f'PASS success: banner {height}px, score top {score_top}px, day/night warning contrast {ratios}')
    return score_top


def ended(page):
    now(page)
    page.evaluate(f"""state.trips=[{TRIP}]; state.catches=[{FISH}];
      state.tripDetailId='v222-ended'; state.justEndedTripId='v222-ended'; switchView('trips');""")
    card = page.locator('.trip-detail-header.trip-ended-card')
    expect(card).to_have_css('background-image', re.compile(r'linear-gradient.*trip-ended-hero.webp'))
    for hour, sky in ((10,'day'),(20,'night')):
        set_contrast_time(page, hour)
        shot(page, 'trip-ended-'+sky)
        values = {name:round(measure_glass_contrast(page, name)[0],2) for name in SUMMARY}
        assert min(values.values()) >=4.5, values
        print(f'PASS ended hero {sky}: {values}')
    page.evaluate('state.catches=[];state.trips[0].catchCount=0; renderTripsView()')
    expect(page.locator('.trip-empty')).to_contain_text('這次行程還沒有魚獲')
    shot(page, 'trip-ended-0catch')
    page.get_by_role('button',name='← 返回行程列表').click()
    my = P2['active_view'](page, 'my')
    expect(my.locator('.my-sub-tab.active')).to_have_text('我的行程')
    my.locator('.trip-card').click()
    expect(page.locator('.trip-ended-card')).to_have_count(0)
    assert 'trip-ended-hero.webp' not in page.locator('.trip-detail-header').evaluate("el=>getComputedStyle(el).backgroundImage")
    shot(page, 'trip-history-detail')


def species(page):
    now(page)
    page.evaluate("""state.formSuccess=false; state.selectedSpecies=null;
      state.skipRecordTripDialogOnce=true; switchView('record');""")
    picker = page.locator('#species-selector')
    common = picker.locator('.sp-card[data-species="泥鯭"]')
    common.click()
    chosen = picker.locator('.sp-card-detail')
    expect(chosen.locator('.sp-name')).to_have_text('泥鯭')
    expect(chosen.locator('.sp-detail-rarity, .sp-detail-row, .sp-detail-desc, .sp-detail-info')).to_have_count(0)
    expect(picker.locator('..').locator('..')).to_have_class(re.compile('record-species-card'))
    expect(page.locator('.record-species-card')).to_have_css('background-image', re.compile('lau-fau-shan.webp'))
    expect(chosen).to_have_css('background-image', 'none')
    assert not any(label in chosen.inner_text() for label in ('學名', '棲息', '常見'))
    expect(chosen.locator('img')).to_be_visible()
    assert chosen.locator('img').evaluate("el=>el.complete && el.naturalWidth > 0")
    bounds = chosen.locator('.sp-detail-photo').bounding_box()
    assert bounds['width'] >= (130 if page.viewport_size['width']==390 else 115), bounds
    assert abs(bounds['width']/bounds['height'] - 16/9)<.03, bounds
    gap = chosen.evaluate("""el => el.querySelector('.sp-detail-photo').getBoundingClientRect().top
      - el.querySelector('.sp-name').getBoundingClientRect().bottom""")
    assert 8 <= gap <= 10, gap
    change = picker.get_by_role('button',name='更改魚種')
    hot = assert_hit(page, change)
    shot(page, 'species-chosen-common', chosen)
    rgb = []
    for hour in (10,20):
        set_contrast_time(page, hour)
        rgb.append(round(measure_glass_contrast(page, '.sp-card-detail .sp-name, .sp-change-btn')[0],2))
    assert min(rgb)>=4.5,rgb
    now(page)
    chosen.locator('.sp-detail-photo').hover()
    page.mouse.down()
    page.wait_for_timeout(550)
    page.mouse.up()
    expect(chosen).to_have_class(re.compile('pinned'))
    expect(chosen.locator('.sp-detail-photo .sp-pin-mark')).to_be_visible()
    assert page.evaluate("state.pinnedSpecies.includes('泥鯭')")
    shot(page, 'species-chosen-pinned', chosen)
    chosen.press('Shift+F10')
    assert not page.evaluate("state.pinnedSpecies.includes('泥鯭')")
    change.click()
    assert common.bounding_box()['height'] == 102
    page.evaluate("selectSpeciesByName('牛廣GT')")
    expect(chosen.locator('.sp-name')).to_have_text('牛廣GT')
    expect(chosen.locator('.sp-detail-rarity')).to_have_count(0)
    shot(page, 'species-chosen-rare', chosen)
    change.click()
    page.evaluate("selectSpeciesByName('其他')")
    expect(chosen.locator('.sp-icon-emoji')).to_be_visible()
    expect(chosen.locator('.sp-detail-row, .sp-detail-desc, .sp-detail-rarity')).to_have_count(0)
    expect(picker.locator('#custom-species')).to_be_visible()
    shot(page, 'species-chosen-custom', picker.locator('.sp-chosen'))
    change.click()
    page.evaluate("""() => {
      const species = FISH_SPECIES.find(f=>f.name==='泥鯭');
      const photo = species.photo;
      species.photo = null;
      selectSpeciesByName('泥鯭');
      species.photo = photo;
    }""")
    expect(chosen.locator('.sp-detail-photo .sp-icon-emoji')).to_be_visible()
    expect(chosen.locator('.sp-detail-row, .sp-detail-desc, .sp-detail-rarity')).to_have_count(0)
    assert 'undefined' not in chosen.inner_text()
    shot(page, 'species-chosen-missing-fields', chosen)
    print(f'PASS species: photo {bounds["width"]:.2f}px, change hit {hot}, contrast {rgb}, hold and Shift+F10')


def entries(page):
    now(page)
    page.evaluate(V218['STORE'])
    page.evaluate("""() => {
      window.inspectedOld = 0;
      const trips = document.getElementById('view-trips');
      new MutationObserver(records=> {
        for (const record of records) {
          for (const node of record.addedNodes) {
            if (node.nodeType===1 && (node.matches('.trip-start-card') || node.querySelector('.trip-start-card'))) inspectedOld++;
          }
        }
      }).observe(trips,{childList:true,subtree:true});
    }""")
    for entry,view in (('my-empty','my'),('map-empty','map'),('success','record'),('ended','trips')):
        page.evaluate(f"""state.activeTrip=null; state.catches=[]; state.trips=[{TRIP}]; state.formSuccess=false; state.mySubTab='log';""")
        if entry=='success':
            page.evaluate('state.formSuccess=true')
        if entry=='ended':
            page.evaluate("state.tripDetailId='v222-ended'; state.justEndedTripId='v222-ended'")
        page.evaluate('switchView',view)
        region=P2['active_view'](page,view)
        label={'my-empty':'記錄第一條魚','map-empty':'去開始行程','success':'開始行程（下一條可以上數量／品種榜）','ended':'▶ 開始新行程'}[entry]
        button=region.get_by_role('button',name=label,exact=True)
        if entry in ('my-empty','map-empty'):
            shot(page, {'my-empty':'empty-record-card','map-empty':'map-empty'}[entry], button)
        page.evaluate('window.inspectedOld=0; window.geoCalls=0')
        button.click()
        trips=P2['active_view'](page,'trips')
        expect(trips.locator('#trip-gps-status')).to_contain_text('示範釣點')
        assert page.evaluate('inspectedOld === 0 && geoCalls === 1')
        shot(page,'entry-'+entry)
        if entry in ('my-empty','map-empty'):
            shot(page, {'my-empty':'empty-record-gps','map-empty':'map-empty-gps'}[entry])
        trips.get_by_role('button',name='取消').click()
        result=P2['active_view'](page, 'my' if entry=='ended' else view)
        if entry=='ended':
            expect(result.locator('.my-sub-tab.active')).to_have_text('我的行程')
            expect(result.locator('.trip-card')).to_be_visible()
        else:
            expect(button).to_be_visible()
        assert page.evaluate("!state.tripPicking && !state.tripPickingFromHome && !state.tripPickingFromRecord && !state.tripPickingFromView")
        shot(page,'cancel-'+entry)
    page.evaluate("switchView('map')")
    page.get_by_role('button',name='去開始行程').click()
    expect(page.locator('#view-trips.active #trip-gps-btn')).to_be_visible()
    page.locator('#bottom-nav [data-view=home]').click()
    assert page.evaluate("!state.tripPicking && !state.tripPickingFromView")
    page.get_by_role('button',name=re.compile('快速釣魚')).click()
    expect(page.locator('#view-trips.active #trip-gps-btn')).to_be_visible()
    page.locator('#view-trips').get_by_role('button',name='取消').click()
    P2['active_view'](page,'home')
    page.evaluate("state.formSuccess=true; switchView('record')")
    page.get_by_role('button',name='開始行程（下一條可以上數量／品種榜）').click()
    page.locator('#view-trips button[onclick="confirmStartTrip();"]').click()
    record=P2['active_view'](page,'record')
    expect(record.locator('#catch-upload')).to_be_visible()
    expect(record.locator('.success-screen')).to_have_count(0)
    page.evaluate("state.catches=[]; state.mySubTab='log'; switchView('my')")
    page.get_by_role('button',name='記錄第一條魚').click()
    expect(page.locator('#view-trips.active')).to_contain_text('行程進行中')
    expect(page.locator('#view-trips #trip-gps-btn')).to_have_count(0)
    assert page.evaluate(r"""() => [...document.querySelectorAll('[onclick]')]
      .filter(el=>/^(?:goToView\('trips'\)|goToTripsHome\(\));?$/.test(el.getAttribute('onclick')))
      .every(el=>el.closest('#active-trip-banner'))""")
    print('PASS entries: four GPS routes, cancellations, no old-page flash, tab reset, live trip and blank form')


if __name__=='__main__':
    with ThreadingHTTPServer(('127.0.0.1',0),partial(P2['QuietHandler'],directory=ROOT)) as server, sync_playwright() as p:
        Thread(target=server.serve_forever,daemon=True).start()
        origin=f'http://127.0.0.1:{server.server_port}'
        browser=p.chromium.launch()
        for size in ((360,740),(390,844)):
            page,check=P2['make_page'](browser,origin,size,with_fish=False,configure=V218['configure_ios'])
            P2['active_view'](page,'home')
            practice(page,check)
            top=success(page)
            ended(page)
            species(page)
            entries(page)
            assert not check['errors'] and not check['supabase'],check
            if BASELINE:
                with ThreadingHTTPServer(('127.0.0.1',0),partial(P2['QuietHandler'],directory=BASELINE)) as old:
                    Thread(target=old.serve_forever,daemon=True).start()
                    previous,_=P2['make_page'](browser,f'http://127.0.0.1:{old.server_port}',size,with_fish=False)
                    expect(previous.locator('#app #app-version')).to_have_text('v221')
                    before=success(previous,baseline=True)
                    print(f'PASS comparative score offset {size[0]}px: {before}px → {top}px ({before-top:.2f}px higher)')
                    assert before - top >= 60, (before, top)
                    previous.close()
            print(f'PASS v222 {size[0]}×{size[1]}')
            page.close()
        browser.close()
