"""離線驗收 v219。設 SHOT_DIR 可輸出三張 390×844 截圖。"""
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
        page.screenshot(path=target / f'v219-{name}-390x844.png', animations='disabled', scale='css')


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
    screenshot(page, 'record-card')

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
    screenshot(page, 'empty-card')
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
    screenshot(page, 'trip-dialog')
    dialog.get_by_role('button', name='取消').click()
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

    trips.click()
    record.click()
    dialog.get_by_role('button', name='開啟行程').click()
    expect(dialog).to_be_hidden()
    expect(page.locator('#trip-picker-confirm')).to_be_visible()
    assert page.evaluate("state.view === 'trips' && !state.activeTrip && state.catches.length === 0 && tripChecks === 1")
    page.locator('#trip-gps-btn').click()
    page.locator('#trip-method-select').select_option('磯釣')
    page.locator('#trip-bait-select').select_option('生蝦')
    page.locator('#trip-picker-confirm').click()
    page.wait_for_function('state.activeTrip?.id === "v219-trip" && !state.tripPicking')
    expect(page.locator('#view-trips')).to_be_visible()
    assert page.evaluate("state.view === 'trips' && state.catches.length === 0")
    page.evaluate('addCatchInTrip()')
    expect(page.locator('#view-record')).to_be_visible()
    expect(dialog).to_be_hidden()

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
      dbAddTrip = async data => ({id:'v219-trip', ...data});
      dbSaveTripStartConditions = async () => {};
      tripConditions = async () => null;
      autoDetectSpot = async () => ({type:'local', spot:'西貢公眾碼頭', distance:30});
      getPositionRobust = onSuccess => onSuccess({coords:{latitude:22.381, longitude:114.274, accuracy:12}});
      showApp(); setupGlobalHandlers(); switchView('my');
    }""")
    check_fish(page)
    check_trip_dialog(page)
    assert not errors, errors
    browser.close()
print('PASS v219 魚影大小、顏色同疊放、示範卡、行程彈框、重量照片同上榜條件')
