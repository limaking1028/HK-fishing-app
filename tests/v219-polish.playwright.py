"""離線驗收魚卡同行程。設 SHOT_DIR 可輸出兩張 v220 截圖。"""
import functools
import http.server
import os
from pathlib import Path
import threading

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]


class Handler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass


def screenshot(page, name):
    if directory := os.environ.get('SHOT_DIR'):
        target = Path(directory)
        target.mkdir(parents=True, exist_ok=True)
        page.screenshot(path=target / f'v220-{name}-390x844.png', animations='disabled', scale='css')


def check_fish(page):
    for width, old_scale in [(200, .36), (390, 390 / 780), (500, .54)]:
        strokes = page.evaluate("""async width => {
          const canvas = document.createElement('canvas');
          canvas.style.cssText = 'position:fixed; inset:0; width:' + width + 'px; height:160px';
          document.body.append(canvas);
          const ctx = canvas.getContext('2d');
          const strokes = [];
          const scales = [];
          const originalScale = ctx.scale.bind(ctx);
          ctx.scale = (x, y) => { scales.push(x); originalScale(x, y); };
          ctx.fillText = () => strokes.push([ctx.fillStyle, ctx.globalAlpha, scales.at(-1)]);
          const fish = initPixelFish(canvas, {innerCard: document.querySelector('.biggest-card-body')});
          try {
            for (let i = 0; i < 15 && !strokes.length; i++) {
              await new Promise(resolve => requestAnimationFrame(resolve));
            }
            return strokes;
          } finally {
            fish.destroy();
            canvas.remove();
          }
        }""", width)
        assert {color for color, _, _ in strokes} == {'#0a3a4a', '#0d4556', '#083241'}
        center_fish = [scale for color, _, scale in strokes if color == '#0d4556']
        assert all(abs(scale - old_scale * 1.3) < 1e-9 for scale in center_fish), center_fish[:3]

    card = page.locator('.biggest-card')
    card.scroll_into_view_if_needed()
    photo = card.locator('.catch-fish-icon img')
    expect(photo).to_be_visible()
    expect(photo).to_have_js_property('complete', True)
    assert photo.evaluate("""img => {
      const icon = img.parentElement;
      const canvas = img.closest('.biggest-card').querySelector('canvas');
      const rect = img.getBoundingClientRect();
      // 暫時畀 canvas 參與 hit testing，直接檢查實際疊放次序。
      canvas.style.pointerEvents = 'auto';
      try {
        const layers = document.elementsFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
        return layers.includes(canvas) && layers.indexOf(img) < layers.indexOf(canvas)
          && Number(getComputedStyle(icon).zIndex) > Number(getComputedStyle(canvas).zIndex);
      } finally {
        canvas.style.pointerEvents = '';
      }
    }""")

    page.evaluate("state.catches = []; renderMyView()")
    body = card.locator('.biggest-card-body')
    button = body.get_by_role('button', name='記錄第一條魚')
    expect(body).to_have_text('記錄第一條魚')
    expect(body.locator(':scope > *')).to_have_count(1)
    expect(card.locator('.biggest-fish')).to_have_count(1)
    assert button.evaluate("""el => {
      const b = el.getBoundingClientRect(), p = el.parentElement.getBoundingClientRect();
      return Math.abs((b.left + b.right) - (p.left + p.right)) < 1
        && Math.abs((b.top + b.bottom) - (p.top + p.bottom)) < 1;
    }""")
    card.scroll_into_view_if_needed()
    button.click()
    assert page.evaluate("state.view === 'trips' && !state.tripPicking && !state.activeTrip && tripChecks === 0")


def check_trip_dialog(page):
    record = page.locator('#bottom-nav [data-view=record]')
    trips = page.locator('#bottom-nav [data-view=trips]')
    dialog = page.get_by_role('dialog', name='開啟行程記錄將有更多釣魚數據分析')
    record.click()
    expect(dialog).to_be_visible()
    assert dialog.evaluate("""el => {
      const r = el.getBoundingClientRect();
      return Math.abs((r.left + r.right) - innerWidth) < 1 &&
        Math.abs((r.top + r.bottom) - innerHeight) < 1;
    }""")
    start = dialog.get_by_role('button', name='開啟行程')
    cancel = dialog.get_by_role('button', name='取消')
    assert start.bounding_box()['x'] + start.bounding_box()['width'] <= cancel.bounding_box()['x']
    expect(cancel).to_be_focused()
    screenshot(page, 'trip-dialog')
    cancel.click()
    assert page.evaluate("state.view === 'record' && !state.tripPicking && !state.activeTrip")
    page.evaluate("renderRecordView(); switchView('record')")
    expect(dialog).to_be_hidden()
    page.locator('#species-selector .sp-card').first.click()
    expect(dialog).to_be_hidden()

    eligibility = page.locator('#elig-box')
    expect(eligibility.locator('.elig-row')).to_have_count(6)
    expect(eligibility).to_contain_text('重量照片（重量王者，審核後上榜）')
    expect(eligibility).not_to_contain_text('新魚種')
    expect(eligibility).not_to_contain_text('點樣拎稱號')
    expect(page.locator('#view-record')).not_to_contain_text('磅／尺相')
    proof = page.locator('#catch-proof')
    expect(proof.locator('..').locator('label')).to_have_text('重量照片')
    proof.set_input_files(ROOT / 'photos/黑鱲.webp')
    expect(page.locator('#proof-preview-container img')).to_have_attribute('alt', '重量照片')
    page.locator('#proof-preview-container').get_by_role('button', name='換一張').click()
    expect(dialog).to_be_hidden()

    picker = page.locator('#view-trips')
    confirm = picker.locator('#trip-picker-confirm')

    trips.click()
    record.click()
    start.click()
    expect(picker.locator('.start-trip-btn')).to_be_visible()
    expect(confirm).to_have_count(0)
    assert page.evaluate('tripChecks === 0')
    picker.locator('.start-trip-btn').click()
    expect(confirm).to_be_visible()
    picker.get_by_role('button', name='取消').click()
    expect(picker.locator('.start-trip-btn')).to_be_visible()
    assert page.evaluate("state.view === 'trips' && !state.activeTrip && tripWrites.length === 0")

    record.click()
    page.clock.set_fixed_time('2026-11-22T14:13:05.000Z')
    start.click()
    expect(dialog).to_be_hidden()
    picker.locator('.start-trip-btn').click()
    expect(confirm).to_be_visible()
    expect(picker.locator('#trip-start-time')).to_have_value('22:13')
    assert page.evaluate("state.view === 'trips' && !state.activeTrip && state.catches.length === 0")
    page.locator('#trip-gps-btn').click()
    page.locator('#trip-method-select').select_option('磯釣')
    page.locator('#trip-bait-select').select_option('生蝦')
    page.clock.set_fixed_time('2026-11-22T14:14:55.000Z')
    page.evaluate('failTripSave = true')
    confirm.click()
    page.wait_for_function('tripWrites.length === 1')
    expect(picker).to_be_visible()
    assert page.evaluate("state.view === 'trips' && !state.activeTrip")

    page.evaluate('failTripSave = false')
    clicked_at = page.evaluate('Date.now()')
    confirm.click()
    expect(page.locator('#view-record')).to_be_visible()
    expect(dialog).to_be_hidden()
    expect(page.locator('#atb-timer')).to_have_text('00:00:00')
    expect(page.locator('#catch-weight')).to_have_value('')
    expect(page.locator('#record-details-summary')).to_contain_text('磯釣 · 生蝦')
    assert page.evaluate("state.catches.length === 0 && state.selectedSpecies === null")
    assert abs(page.evaluate('Date.parse(tripWrites.at(-1).started_at)') - clicked_at) < 2000
    assert page.evaluate('snapshotAt') == clicked_at
    screenshot(page, 'record-timer')

    page.evaluate("state.activeTrip = null; tripsLib.stopTimer(); tripsLib.clearActiveTrip()")
    trips.click()
    picker.locator('.start-trip-btn').click()
    expect(confirm).to_be_visible()
    page.locator('#trip-gps-btn').click()
    picker.locator('#trip-start-time').fill('21:44')
    confirm.click()
    page.wait_for_function('state.activeTrip && !state.tripPicking')
    expect(page.locator('#view-record')).to_be_visible()
    expect(dialog).to_be_hidden()
    assert page.evaluate("state.view === 'record' && tripWrites.at(-1).started_at === '2026-11-22T13:44:00.000Z'")
    assert page.evaluate('snapshotAt === Date.parse(tripWrites.at(-1).started_at)')

    page.evaluate("""() => {
      state.activeTrip = null;
      switchView('trips');
      state.tutorial = {on:true, step:4};
      switchView('record');
    }""")
    expect(page.locator('#view-record')).to_be_visible()
    expect(dialog).to_be_hidden()


with http.server.ThreadingHTTPServer(
    ('127.0.0.1', 0), functools.partial(Handler, directory=str(ROOT))
) as server, sync_playwright() as p:
    threading.Thread(target=server.serve_forever, daemon=True).start()
    origin = f'http://127.0.0.1:{server.server_port}'
    browser = p.chromium.launch()
    page = browser.new_page(viewport={'width':390, 'height':844}, is_mobile=True, has_touch=True,
                            locale='zh-HK', reduced_motion='reduce', service_workers='block')
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.route('**/*', lambda route: route.continue_() if route.request.url.startswith(origin + '/') else route.abort())
    page.add_init_script("localStorage.setItem('hk-fishing-analytics-consent','no'); localStorage.setItem('sw-cleared-v106','1');")
    page.goto(origin + '/index.html')
    page.evaluate("""() => {
      state.user = {id:'v219-fixture'};
      state.catches = [{
        id:'v219-fish', species:'黑鱲', weight:2.5, length:40, isMine:true,
        spot:'西貢公眾碼頭', date:'2026-11-21', time:'10:05', photoUrl:'/photos/黑鱲.webp'
      }];
      weightLib.setPref('jin');
      sb = {rpc: async () => ({data:false})};
      window.tripChecks = 0;
      dbFindOpenTrip = async () => { tripChecks++; return {trip:null}; };
      dbLoadTrips = async () => [];
      window.tripWrites = [];
      window.failTripSave = false;
      dbAddTrip = async data => {
        tripWrites.push(data);
        return failTripSave ? null : {id:'v220-trip', ...data};
      };
      dbSaveTripStartConditions = async () => {};
      tripConditions = async (_, at) => { window.snapshotAt = at; return null; };
      autoDetectSpot = async () => ({type:'local', spot:'西貢公眾碼頭', distance:30});
      getPositionRobust = onSuccess => onSuccess({coords:{latitude:22.381, longitude:114.274, accuracy:12}});
      showApp(); setupGlobalHandlers(); switchView('my');
    }""")
    check_fish(page)
    check_trip_dialog(page)
    assert not errors, errors
    browser.close()
print('PASS 魚影、示範卡、重量照片、行程彈框、返回記錄、即時計時同補開時間')
