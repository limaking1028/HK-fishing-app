"""Offline v218 Web/iOS acceptance. APPV218_ROOT selects an ios:sync www directory."""
from datetime import datetime, timedelta, timezone
from functools import partial
from http.server import ThreadingHTTPServer
from io import BytesIO
import json
import os
from pathlib import Path
import re
import runpy
from threading import Thread

from PIL import Image
from playwright.sync_api import expect, sync_playwright

from ui_glass import measure_glass_contrast


ROOT = Path(__file__).resolve().parents[1]
APP_ROOT = Path(os.getenv('APPV218_ROOT', str(ROOT)))
MANIFEST = APP_ROOT / 'hkf-env.json'
IOS = json.loads(MANIFEST.read_text()) if MANIFEST.is_file() else None
P2 = runpy.run_path(str(Path(__file__).with_name('ui-p2.playwright.py')))
ACTIVE_VIEW = P2['active_view']
NOW = datetime.fromisoformat('2026-11-15T11:30:00+08:00')
REMINDER = '你嘅行程仲進行緊，記得完咗撳結束'
DENIED_HINT = '請到設定 › 通知 › 釣港 開啟通知，離開 App 1 小時後先收到行程提醒'
PROOF_HINT = '重量王者：行程結束後 5 小時內補重量同磅相（審核後上榜）'
RULES = [
    '1. 即場影魚相，30 分鐘內上載，香港範圍；同一張相只計一次，只計列表內魚種。',
    '2. 數量王者同品種王者：行程入面記錄嘅魚獲就計。',
    '3. 重量王者：行程結束後 5 小時內補重量同磅相。',
    '品種王者每個新魚種第一次要管理員睇相審核一次。日期唔可以係未來或者早過 7 日前。重量王者經管理員審核後先上榜。',
    '由系統自動判定，唔達標嘅魚獲仍會保存喺「我的魚獲」。排行榜只顯示名稱、魚種、重量同日期，唔會顯示釣點。',
]

STORE = """() => {
  const profile = state.user;
  const tables = { users: [profile], fishing_trips: [], catches: [], trip_tallies: [] };
  window.fixtureRows = tables;
  const writes = { fishing_trips: [], catches: [], photos: [] };
  window.fixtureWrites = writes;
  sb = {
    ...sb,
    from(table) {
      const rows = tables[table] || [];
      let method = 'select', patch, resultLimit, compare = () => true;
      const select = () => {
        if (method === 'insert' || method === 'upsert') {
          const row = { id: `fixture-${table}-${rows.length + 1}`, created_at: new Date().toISOString(), ...patch };
          if (table === 'fishing_trips') row.ended_at = null;
          if (table === 'catches') row.leaderboard_eligible = true;
          rows.push(row);
          writes[table].push({ ...patch, operation: method });
          return { data: [row] };
        }
        if (method === 'update') {
          if (table === 'catches' && window.rejectFixtureSupplement) return { error: { message: 'supplement_window_closed' } };
          const matches = rows.filter(compare);
          for (const row of matches) Object.assign(row, patch);
          writes[table].push({ ...patch, operation: method });
          return { data: matches };
        }
        return { data: rows.filter(compare).slice(0, resultLimit) };
      };
      const single = () => {
        const result = select();
        return { ...result, data: result.data?.[0] || null };
      };
      const filter = predicate => { const previous = compare; compare = row => previous(row) && predicate(row); return query; };
      const query = {
        then: resolve => resolve(select()),
        select: () => query, or: () => query, order: () => query,
        eq: (name, value) => filter(row => row[name] === value),
        in: (name, values) => filter(row => values.includes(row[name])),
        is: (name, value) => filter(row => row[name] === value),
        limit: n => { resultLimit = n; return query; },
        insert: row => { method = 'insert'; patch = row; return query; },
        upsert: row => { method = 'upsert'; patch = row; return query; },
        update: row => { method = 'update'; patch = row; return query; },
        maybeSingle: async () => single(), single: async () => single()
      };
      return query;
    },
    storage: { from: bucket => ({
      upload: async path => { writes.photos.push({bucket, path}); return {data:{path}}; },
      getPublicUrl: () => ({data:{publicUrl:'./photos/泥鯭.webp'}})
    })}
  };
  state.trips = [];
  state.catches = [];
  navigator.geolocation.getCurrentPosition = ok => {
    geoCalls++;
    ok({coords:{latitude:22.3, longitude:114.2, accuracy:13}});
  };
  autoDetectSpot = async () => ({type:'local', spot:'示範釣點', distance:10});
  window.confirm = () => true;
}"""


def configure_ios(page):
    if not IOS:
        return
    prefix = f'hkf:v2:{IOS["env"]}:{IOS["ref"]}:'
    owner = P2['PROFILE']['id']
    page.add_init_script(f"""
      localStorage.setItem({json.dumps(prefix + owner + ':hkf-tutorial-seen')}, '1');
      localStorage.setItem({json.dumps(prefix + owner + ':hk-push-asked%3A' + owner)}, '1');
      localStorage.setItem({json.dumps(prefix + 'device:hk-fishing-analytics-consent')}, 'no');
      window.fixtureNativeLog = [];
      window.fixtureNativePermission = 'prompt';
      window.Capacitor = {{isNativePlatform: () => true, getPlatform: () => 'ios', Plugins: {{
        App: {{addListener(name, fn) {{if (name === 'appStateChange') window.fixtureAppState = fn;}}}},
        LocalNotifications: {{
          checkPermissions: async () => {{
            fixtureNativeLog.push(['check', fixtureNativePermission]);
            return {{display:fixtureNativePermission}};
          }},
          requestPermissions: async () => {{
            fixtureNativeLog.push(['request']);
            fixtureNativePermission = 'denied';
            return {{display:'denied'}};
          }},
          schedule: async options => {{fixtureNativeLog.push(['schedule', options.notifications[0]]);}},
          cancel: async options => {{fixtureNativeLog.push(['cancel', options.notifications[0].id]);}}
        }}
      }}}};
    """)
    cdp = page.context.new_cdp_session(page)
    cdp.send('Emulation.setSafeAreaInsetsOverride', {'insets': {'top': 47, 'right': 0, 'bottom': 34, 'left': 0}})


def screenshot(page, name, focus=None):
    if not (shots := os.getenv('APPV218_SHOTS')):
        return
    expect(page.locator('#toast.show')).to_have_count(0)
    if focus:
        focus.evaluate("el => el.scrollIntoView({block:'center', behavior:'instant'})")
    path = Path(shots)
    path.mkdir(parents=True, exist_ok=True)
    size = page.viewport_size
    page.screenshot(path=path / f'{name}-{size["width"]}x{size["height"]}.jpg', type='jpeg', quality=89,
                    animations='disabled', scale='css')


def gps_picker(page):
    page.locator('#view-home .ui-quick-action').click()
    trips = ACTIVE_VIEW(page, 'trips')
    expect(trips.locator('#trip-gps-status')).to_contain_text('示範釣點')
    expect(trips.locator('#trip-tide-preview')).to_have_count(0)
    expect(trips).not_to_contain_text('資料來源：HKO')
    start = trips.get_by_role('button', name='開始行程')
    cancel = trips.get_by_role('button', name='取消')
    for button in (start, cancel):
        assert button.bounding_box()['height'] >= 52
        assert int(button.evaluate("el => parseInt(getComputedStyle(el).fontSize)")) >= 18
        if not IOS or IOS['env'] == 'prod':
            assert button.bounding_box()['y'] + button.bounding_box()['height'] <= page.locator('#bottom-nav').bounding_box()['y']
    assert start.bounding_box()['width'] > cancel.bounding_box()['width']
    assert page.evaluate('window.scrollY === 0 && document.getElementById("main").scrollTop === 0')
    toggle = trips.get_by_role('button', name='修改行程開始時間')
    expect(toggle.locator('strong')).to_have_text('11:30')
    assert toggle.locator('strong').evaluate("el => parseInt(getComputedStyle(el).fontSize)") >= 28
    assert toggle.locator('time span').evaluate("el => parseInt(getComputedStyle(el).fontSize)") >= 16
    assert measure_glass_contrast(page, '#view-trips .trip-today', whole_view=True)[0] >= 4.5
    screenshot(page, '01-gps-picker')

    assert not IOS or page.evaluate('fixtureNativeLog.every(call => call[0] !== "request")')
    toggle.click()
    editor = trips.locator('#trip-start-editor')
    expect(editor).to_be_visible()
    expect(editor.locator('#trip-start-date')).to_have_value('2026-11-15')
    expect(editor.locator('#trip-start-time')).to_have_value('11:30')
    screenshot(page, '02-gps-edit-time')
    editor.locator('#trip-start-time').fill('12:00')
    expect(editor.locator('#trip-start-error')).to_contain_text('6 小時前')
    start.click()
    assert page.evaluate('fixtureWrites.fishing_trips.length === 0')
    editor.locator('#trip-start-time').fill('05:29')
    expect(editor.locator('#trip-start-error')).not_to_be_empty()
    editor.get_by_role('button', name='用而家時間').click()
    expect(editor.locator('#trip-start-error')).to_be_empty()
    editor.locator('#trip-start-time').fill('10:45')
    expect(toggle.locator('strong')).to_have_text('10:45')
    expect(toggle.locator('time')).to_have_attribute('datetime', '2026-11-15T02:45:00.000Z')
    moon = page.evaluate("Astro.getMoonPhase(new Date('2026-11-15T10:45:00+08:00'))")
    expect(toggle.locator('.trip-today-moon')).to_have_text(f'{moon["emoji"]} {moon["name"]}')
    trips.locator('#trip-method-select').select_option('路亞')
    trips.locator('#trip-bait-select').select_option('麵包')
    if IOS:
        page.evaluate("""() => {
          HKF.local.setItem('hkf-trip-notification-asked', '1');
          const find = dbFindOpenTrip;
          dbFindOpenTrip = async () => {
            dbFindOpenTrip = find;
            await new Promise(resolve => { window.releaseFixtureTripCheck = resolve; });
            return find();
          };
        }""")
    start.click()
    if IOS:
        page.wait_for_function("fixtureNativeLog.filter(c => c[0] === 'request').length === 1")
        assert page.evaluate('fixtureWrites.fishing_trips.length === 0')
        page.evaluate('releaseFixtureTripCheck()')
    ACTIVE_VIEW(page, 'record')
    assert page.evaluate("fixtureWrites.fishing_trips[0].started_at === '2026-11-15T02:45:00.000Z' && state.tripPickingStartAt === null")
    page.locator('.atb-actions').get_by_role('button', name='編輯').click()
    expect(trips.locator('.trip-today strong')).to_have_text('10:45')
    expect(toggle).to_have_count(0)
    expect(editor).to_have_count(0)
    trips.get_by_role('button', name='儲存變更').click()
    page.wait_for_function("fixtureWrites.fishing_trips.length === 2 && !state.editingActiveTrip")
    if IOS:
        assert page.evaluate("fixtureNativeLog.filter(c => c[0] === 'request').length === 1")
    page.locator('#bottom-nav [data-view="record"]').click()


def record_catch(page):
    record = ACTIVE_VIEW(page, 'record')
    expect(record.locator(':scope > section').first).to_have_class(re.compile('record-photos'))
    expect(record.locator('#species-pin-help')).to_have_text('長按可收藏')
    expect(record.locator('.sp-section-title, .sp-count')).to_have_count(0)
    expect(record.locator('.catch-defaults')).not_to_have_attribute('open', '')
    expect(record.locator('#gps-btn')).to_be_hidden()
    expect(record.locator('#catch-weight')).to_be_hidden()
    notes = record.locator('.catch-defaults #catch-notes')
    expect(notes).to_have_count(1)
    expect(notes).to_be_hidden()
    summary = record.locator('.catch-defaults > summary')
    moon = page.evaluate('Astro.getMoonPhase(new Date()).name')
    expect(summary).to_contain_text(f'示範釣點 · 路亞 · 麵包 · 11月15日 11:30')
    expect(summary).to_contain_text(moon)
    assert record.locator('.sp-grid .sp-card').evaluate_all("""cards => {
      const sizes = new Set(cards.map(card => card.offsetHeight));
      return sizes.size === 1 && cards.every(card => {
        const r = card.getBoundingClientRect(), image = card.querySelector('.sp-icon').getBoundingClientRect();
        const name = card.querySelector('.sp-name').getBoundingClientRect();
        return Math.abs(r.left + r.right - image.left - image.right) < 2
          && Math.abs(r.left + r.right - name.left - name.right) < 2
          && Math.abs(r.top + r.bottom - image.top - name.bottom) < 2;
      });
    }""")
    page.evaluate("window.scrollTo(0,0)")
    screenshot(page, '03-record-top')
    screenshot(page, '04-record-defaults-collapsed', summary)
    summary.click()
    expect(record.locator('#gps-btn')).to_be_visible()
    expect(record.locator('#catch-method')).to_be_visible()
    expect(notes).to_be_visible()
    notes.fill('示範備註')
    record.locator('#catch-method').select_option('手絲')
    record.locator('#catch-bait').select_option('其他')
    record.locator('#custom-bait').fill('示範釣餌')
    record.locator('#catch-spot').select_option('秘點')
    record.locator('.catch-datetime summary').click()
    record.locator('#catch-time').fill('11:22')
    expect(summary).to_contain_text('秘點 · 手絲 · 示範釣餌 · 11月15日 11:22')
    expect(summary).not_to_contain_text('示範釣點')
    screenshot(page, '05-record-defaults-expanded', summary)
    summary.click()

    record.locator('.sp-card[data-species="泥鯭"]').first.click()
    expect(record.locator('#elig-box')).to_contain_text('○ ' + PROOF_HINT)
    expect(record.locator('#elig-box')).not_to_contain_text('已填重量')
    section = record.locator('.catch-weight-later')
    section.locator('summary').click()
    weight = record.locator('#catch-weight')
    section.locator('#catch-weight-unit').select_option('kg')
    weight.fill('70')
    record.locator('button[onclick="submitCatch()"]').click()
    expect(page.locator('#toast')).to_contain_text('重量必須少於')
    weight.fill('')
    section.locator('summary').click()

    proof = BytesIO()
    Image.new('RGB', (64, 64), color='teal').save(proof, 'JPEG')
    photo = {'name':'fixture.jpg','mimeType':'image/jpeg','buffer':proof.getvalue()}
    # Use a fresh camera-style file timestamp so the eligibility preview can pass.
    page.evaluate("""() => {
      const dt = new DataTransfer();
      dt.items.add(new File(['fixture'], 'fish.jpg', { type:'image/jpeg', lastModified:Date.now() }));
      document.getElementById('catch-photo').files = dt.files;
      previewPhoto(document.getElementById('catch-photo'));
    }""")
    # Remove the synthetic file after preview validation; real JPEG upload is covered by the supplement below.
    expect(record.locator('#elig-box')).to_contain_text('符合上榜條件')
    page.evaluate("clearPhotoSelection('catch')")
    record.get_by_role('button', name='送出魚獲記錄').click()
    expect(record.locator('.sc-w')).to_have_text('未填重量')
    page.wait_for_function("fixtureWrites.catches.some(c => c.operation === 'upsert')")
    payload = page.evaluate("fixtureWrites.catches.find(c => c.operation === 'upsert')")
    assert [payload.get(k, 'not sent') for k in ('weight','weight_kg','weight_input','weight_unit')] == [None]*4
    assert isinstance(payload['trip_id'], str)
    assert payload['notes'] == '示範備註'
    expect(page.locator('.atb-meta')).to_contain_text('未填重量')
    return photo


def visibility(page, hidden):
    page.evaluate("""hidden => {
      if (window.fixtureAppState) window.fixtureAppState({isActive:!hidden});
      else {
        Object.defineProperty(document,'visibilityState',{configurable:true,value:hidden ? 'hidden' : 'visible'});
        document.dispatchEvent(new Event('visibilitychange'));
      }
    }""", hidden)


def reminders(page):
    bar = page.locator('#trip-return-reminder')
    visibility(page, True)
    page.clock.set_fixed_time(NOW + timedelta(minutes=20))
    visibility(page, False)
    expect(bar).to_be_hidden()
    visibility(page, True)
    page.clock.set_fixed_time(NOW + timedelta(hours=1, minutes=21))
    visibility(page, False)
    expect(bar.locator('p')).to_have_text(REMINDER)
    expect(bar).to_be_visible()
    screenshot(page, '10-return-reminder', bar)
    bar.get_by_role('button', name='繼續').click()
    expect(bar).to_be_hidden()
    page.evaluate('showTripReturnReminder()')
    expect(bar).to_be_hidden()
    if not IOS:
        return NOW + timedelta(hours=1, minutes=21)

    page.evaluate("fixtureNativePermission = 'granted'")
    visibility(page, True)
    page.wait_for_function("fixtureNativeLog.some(c => c[0] === 'schedule')")
    scheduled = page.evaluate("fixtureNativeLog.find(c => c[0] === 'schedule')[1]")
    assert scheduled['body'] == REMINDER and scheduled['id'] == 2180
    scheduled_at = page.evaluate("fixtureNativeLog.find(c => c[0] === 'schedule')[1].schedule.at.toISOString()")
    assert scheduled_at == (NOW + timedelta(hours=2, minutes=21)).astimezone(timezone.utc).isoformat(timespec='milliseconds').replace('+00:00','Z')
    page.clock.set_fixed_time(NOW + timedelta(hours=2, minutes=22))
    page.evaluate("fixtureNativeLog.length = 0")
    visibility(page, False)
    page.wait_for_function("fixtureNativeLog.some(c => c[0] === 'cancel' && c[1] === 2180)")
    expect(bar).to_be_hidden()
    return NOW + timedelta(hours=2, minutes=22)


def supplement(page, at, photo):
    if IOS:
        page.evaluate('fixtureNativeLog.length = 0')
    page.locator('.atb-actions').get_by_role('button', name='結束', exact=True).click()
    if IOS:
        page.wait_for_function("fixtureNativeLog.some(c => c[0] === 'cancel' && c[1] === 2180)")
    trips = ACTIVE_VIEW(page, 'trips')
    expect(trips.locator('.trip-ended-title')).to_have_text('行程已結束')
    page.clock.set_fixed_time(at + timedelta(minutes=1))
    page.evaluate("openMyTrips()")
    card = ACTIVE_VIEW(page, 'my').locator('.my-trip-history .trip-card')
    expect(card).to_contain_text('15/11 10:45 補資料剩 4 小時 59 分')
    screenshot(page, '06-ended-trip-countdown')
    card.click()
    row = trips.locator('button.trip-catch-mini')
    expect(row).to_contain_text('未填重量')
    expect(row.locator('.supplement-missing')).to_have_text('欠重量・欠磅相')
    expect(row).to_contain_text('補資料剩 4 小時 59 分')
    sheet = page.get_by_role('dialog', name='補資料')
    row.click()
    expect(sheet).to_be_visible()
    assert measure_glass_contrast(page, '#catch-supplement-countdown', overlay='#catch-supplement')[0] >= 4.5
    screenshot(page, '07-supplement-sheet')
    sheet.locator('#supplement-weight').fill('650')
    sheet.locator('#supplement-unit').select_option('g')
    sheet.locator('#supplement-length').fill('25')
    sheet.locator('#supplement-proof').set_input_files(photo)
    sheet.get_by_role('button', name='儲存').click()
    expect(sheet).to_be_hidden()
    page.wait_for_function("state.catches.some(c => c.weight === 0.65 && c.proofPath)")
    assert page.evaluate("""fixtureWrites.catches.some(c => c.weight_kg === 0.65 && c.weight_input === 650 && c.length === 25) &&
        fixtureWrites.photos.some(c => c.bucket === 'catch-proof' && c.path.startsWith(state.user.id + '/')) &&
        fixtureWrites.fishing_trips.some(c => c.total_weight_kg === 0.65 && !('ended_at' in c))""")
    page.clock.set_fixed_time(at + timedelta(hours=4, minutes=1))
    page.evaluate("refreshSupplementCountdowns()")
    locked = trips.locator('div.trip-catch-mini').filter(has_text='等待審核')
    expect(locked.locator('.catch-review-status')).to_have_text('等待審核')
    expect(locked.locator('.supplement-action, .supplement-edit, .supplement-time')).to_have_count(0)
    expect(row).to_have_count(0)
    locked.click()
    expect(sheet).to_be_hidden()
    page.evaluate("""async () => {
      const reviewed = fixtureRows.catches[0];
      fixtureRows.catches.push({...reviewed, id:'fixture-retry', length:null, leaderboard_eligible:false});
      state.catches = await dbLoadCatches();
      renderTripsView();
    }""")
    trips.locator('[data-supplement-id="fixture-retry"]').click()
    expect(sheet).to_be_visible()
    expect(sheet.locator('#catch-supplement-countdown')).to_have_text('補資料剩 59 分')
    sheet.locator('#supplement-length').fill('26')
    page.evaluate('window.rejectFixtureSupplement = true')
    sheet.get_by_role('button', name='儲存').click()
    expect(sheet).to_be_hidden()
    expect(page.locator('#toast')).to_contain_text('已截止，補唔到資料')
    page.wait_for_function("!document.querySelector('#catch-supplement button[type=submit]').disabled")
    page.evaluate("""() => {
      window.rejectFixtureSupplement = false;
      const reviewed = fixtureRows.catches[0];
      fixtureRows.catches.push({...reviewed, id:'fixture-excluded',
        leaderboard_eligible:false, ineligible_reason:'admin_excluded'});
      fixtureRows.catches.push({...reviewed, id:'fixture-unweighed', weight:null, leaderboard_eligible:true,
        weight_kg:null, weight_input:null, weight_unit:null, proof_path:null, length:null});
    }""")
    page.clock.set_fixed_time(at + timedelta(hours=5, minutes=1))
    page.evaluate("async () => {state.catches = await dbLoadCatches(); openMyTrips();}")
    expect(card).to_contain_text('已截止')
    card.click()
    expect(trips.locator('.trip-catch-mini').filter(has_text='未填重量')).to_contain_text('已截止')
    expect(trips.locator('[data-status="rejected"]')).to_have_text('審核未通過')
    expect(trips.locator('[data-status="pending"]')).to_have_text('等待審核')
    for complete in trips.locator('.trip-catch-mini').filter(has=trips.locator('.catch-review-status')).all():
        expect(complete.locator('.supplement-action, .supplement-edit, .supplement-time')).to_have_count(0)
    expect(trips.get_by_text('已上榜', exact=True)).to_have_count(0)
    expect(trips.locator('button.trip-catch-mini')).to_have_count(0)
    assert 'NaN' not in trips.inner_text()
    screenshot(page, '08-supplement-closed', trips.locator('.trip-catch-mini').filter(has_text='已截止'))

    page.locator('#bottom-nav [data-view="my"]').click()
    my = ACTIVE_VIEW(page, 'my')
    my.get_by_role('button', name='魚獲記錄').click()
    expect(my.locator('.catch-card').filter(has_text='未填重量')).to_contain_text('已截止')
    assert 'NaN' not in my.inner_text()


def auto_end_and_no_spot(page):
    page.evaluate("""async () => {
      const expired = {id:'expired-fixture', user_id:state.user.id, spot:'示範舊行程',
        started_at:new Date(Date.now()-13*3600000).toISOString(), ended_at:null};
      fixtureRows.fishing_trips.push(expired);
      window.expiredExpected = new Date(Date.parse(expired.started_at)+12*3600000).toISOString();
      await resumeActiveTrip();
    }""")
    assert page.evaluate("""state.activeTrip === null && !tripsLib.loadActiveTrip()
       && fixtureRows.fishing_trips.find(t => t.id === 'expired-fixture').ended_at === expiredExpected""")
    expect(page.locator('#toast')).to_contain_text('行程開咗超過 12 小時，已自動結束')
    expect(page.locator('#view-trips .trip-ended-title:visible')).to_have_count(0)
    page.locator('#bottom-nav [data-view="home"]').click()
    page.locator('#view-home .ui-quick-action').click()
    trips = ACTIVE_VIEW(page, 'trips')
    expect(trips.locator('#trip-gps-status')).to_contain_text('示範釣點')
    expect(trips.locator('#trip-gps-btn')).to_be_visible()
    trips.get_by_role('button', name='取消').click()
    ACTIVE_VIEW(page, 'home')
    expect(page.get_by_text('準備好去釣魚？', exact=True)).to_be_hidden()
    page.evaluate("""() => {
      state.formSuccess = false; state.selectedSpot = ''; state.customSpot = ''; state.selectedSpecies = null;
      state.catchLat = null; state.catchLng = null;
      switchView('record');
    }""")
    page.locator('#record-trip-dialog').get_by_role('button', name='取消').click()
    record = ACTIVE_VIEW(page, 'record')
    expect(record.locator('#catch-spot-visible #gps-btn')).to_be_visible()
    expect(record.locator('.catch-defaults')).not_to_have_attribute('open', '')
    record.locator('.sp-card').first.click()
    record.get_by_role('button', name='送出魚獲記錄').click()
    expect(record.locator('#gps-auto-box')).to_have_class(re.compile('flash-need'))
    expect(record.locator('#gps-auto-box')).to_be_in_viewport()
    expect(record.locator('.catch-defaults')).to_have_attribute('open', '')


def ios_permission_cases(page):
    page.evaluate("""() => {
      const original = toast;
      window.fixtureToastMessages = [];
      toast = (message, duration) => {
        fixtureToastMessages.push(message);
        original(message, duration);
      };
    }""")
    for status, native, requests, hints in (
        ('granted', True, 0, 0),
        ('denied', True, 0, 1),
        ('prompt', True, 1, 1),
        ('prompt-with-rationale', True, 1, 1),
        ('prompt', False, 0, 0),
    ):
        page.locator('#bottom-nav [data-view="home"]').click()
        page.locator('#view-home .ui-quick-action').click()
        trips = ACTIVE_VIEW(page, 'trips')
        start = trips.get_by_role('button', name='開始行程')
        expect(start).to_be_enabled()
        page.evaluate("""({status, native}) => {
          fixtureNativePermission = status;
          window.Capacitor.isNativePlatform = () => native;
          fixtureNativeLog.length = 0;
          fixtureToastMessages.length = 0;
        }""", {'status': status, 'native': native})
        start.click()
        ACTIVE_VIEW(page, 'record')
        if hints:
            expect(page.locator('#toast')).to_have_text(DENIED_HINT)
        assert page.evaluate("fixtureNativeLog.filter(c => c[0] === 'request').length") == requests
        assert page.evaluate("hint => fixtureToastMessages.filter(s => s === hint).length", DENIED_HINT) == hints
        assert page.evaluate("fixtureNativeLog.some(c => c[0] === 'check')") == native
        page.evaluate('endTrip(true)')
        expect(trips.locator('.trip-ended-title')).to_be_visible()
    page.evaluate('window.Capacitor.isNativePlatform = () => true')


def exercise(browser, origin, size):
    page, check = P2['make_page'](browser, origin, size, configure=configure_ios)
    page.emulate_media(reduced_motion='reduce')
    ACTIVE_VIEW(page, 'home')
    page.evaluate(STORE)
    gps_picker(page)
    photo = record_catch(page)
    at = reminders(page)
    supplement(page, at, photo)
    auto_end_and_no_spot(page)
    if IOS:
        ios_permission_cases(page)
    page.locator('#bottom-nav [data-view="community"]').click()
    page.locator('#view-community').get_by_role('button', name='排行榜', exact=True).click()
    page.get_by_role('button', name='上榜條件').click()
    dialog = page.get_by_role('dialog', name='上榜條件')
    expect(dialog).to_be_visible()
    assert dialog.locator('.lb-rules').inner_text().splitlines() == RULES
    screenshot(page, '09-leaderboard-rules')
    assert not check['errors'] and not check['supabase'], check
    page.close()


if __name__ == '__main__':
    handler = partial(P2['QuietHandler'], directory=APP_ROOT)
    with ThreadingHTTPServer(('127.0.0.1', 0), handler) as server, sync_playwright() as p:
        Thread(target=server.serve_forever, daemon=True).start()
        origin = f'http://127.0.0.1:{server.server_port}'
        browser = p.chromium.launch()
        for size in ((360, 740), (390, 844)):
            exercise(browser, origin, size)
            print(f'PASS {size[0]}×{size[1]} {IOS["env"] if IOS else "web"} A–G offline')
        browser.close()
