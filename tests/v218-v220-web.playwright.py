"""網頁版 v218–v220 離線驗收。APPV218_ROOT 選 iOS www，SHOT_DIR 輸出截圖。"""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
from threading import Thread

from playwright.sync_api import expect, sync_playwright


ROOT = Path(os.getenv('APPV218_ROOT', str(Path(__file__).resolve().parents[1])))
PHOTO = ROOT / 'photos/黑鱲.webp'
PROOF = ROOT / 'photos/白鱲.webp'
MANIFEST = ROOT / 'hkf-env.json'
CONSENT_KEY = 'hk-fishing-analytics-consent'
if MANIFEST.is_file():
    ios = json.loads(MANIFEST.read_text())
    CONSENT_KEY = f'hkf:v2:{ios["env"]}:{ios["ref"]}:device:{CONSENT_KEY}'


class Handler(SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass


def screenshot(page, name):
    if directory := os.environ.get('SHOT_DIR'):
        target = Path(directory)
        target.mkdir(parents=True, exist_ok=True)
        page.screenshot(path=target / f'{name}-390x844.png', animations='disabled', scale='css')


with ThreadingHTTPServer(('127.0.0.1', 0), partial(Handler, directory=ROOT)) as server, sync_playwright() as p:
    Thread(target=server.serve_forever, daemon=True).start()
    origin = f'http://127.0.0.1:{server.server_port}'
    browser = p.chromium.launch()
    page = browser.new_page(viewport={'width':390, 'height':844}, is_mobile=True, has_touch=True,
                            locale='zh-HK', service_workers='block')
    page.route('**/*', lambda r: r.continue_() if r.request.url.startswith(origin + '/') else r.abort())
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.add_init_script(f"localStorage.setItem({json.dumps(CONSENT_KEY)},'no'); localStorage.setItem('sw-cleared-v106','1');")
    page.goto(origin + '/index.html')
    page.evaluate("""() => {
      state.user = {id:'web-offline-fixture'};
      state.catches = [{id:'fixture-fish', species:'黑鱲', weight:2.5, length:40,
        isMine:true, spot:'西貢公眾碼頭', date:'2026-11-21', time:'10:05', photoUrl:'/photos/黑鱲.webp'}];
      sb = {rpc: async () => ({data:false})};
      window.tripChecks = 0;
      window.geoCalls = 0;
      Object.defineProperty(navigator, 'geolocation', {value: {
        getCurrentPosition: ok => { geoCalls++; ok({coords: {latitude:22.3, longitude:114.2, accuracy:25}}); }
      }});
      autoDetectSpot = async () => ({type:'local', spot:'示範釣點', distance:10});
      dbFindOpenTrip = async () => { tripChecks++; return {trip:null}; };
      dbLoadTrips = async () => [];
      dbAddTrip = async data => ({id:'fixture-trip', ...data});
      tripConditions = async () => null;
      dbSaveTripStartConditions = async () => {};
      showApp();
      setupGlobalHandlers();
      switchView('my');
    }""")
    card = page.locator('.biggest-card')
    expect(card).to_contain_text('黑鱲')
    expect(card).to_contain_text('個人紀錄，唔代表排行榜名次')
    expect(card.locator('canvas')).to_have_count(1)
    card.scroll_into_view_if_needed()
    screenshot(page, 'record-card')
    assert card.evaluate("""el => {
      const fish = el.querySelector('canvas');
      const icon = el.querySelector('.catch-fish-icon');
      return Number(getComputedStyle(icon).zIndex) > Number(getComputedStyle(fish).zIndex);
    }""")
    page.evaluate('state.catches = []; renderMyView()')
    button = card.get_by_role('button', name='記錄第一條魚')
    expect(card.locator('.biggest-card-body')).to_have_text('記錄第一條魚')
    card.scroll_into_view_if_needed()
    screenshot(page, 'empty-card')
    button.click()
    picker = page.locator('#view-trips.active')
    expect(picker.locator('#trip-gps-btn')).to_be_visible()
    expect(picker.locator('.start-trip-btn')).to_have_count(0)
    page.wait_for_function("state.view === 'trips' && state.tripPicking && tripChecks === 1 && geoCalls === 1")
    picker.get_by_role('button', name='取消').click()
    expect(button).to_be_visible()
    assert page.evaluate("state.view === 'my' && !state.catches.length")

    record = page.locator('[data-view=record]')
    record.click()
    dialog = page.get_by_role('dialog', name='開啟行程記錄將有更多釣魚數據分析')
    cancel = dialog.get_by_role('button', name='取消')
    start = dialog.get_by_role('button', name='開啟行程')
    expect(cancel).to_be_focused()
    assert start.bounding_box()['x'] < cancel.bounding_box()['x']
    screenshot(page, 'trip-dialog')
    cancel.click()
    assert page.evaluate("state.view === 'record'")
    page.evaluate('renderRecordView()')
    expect(dialog).to_be_hidden()
    expect(page.locator('#elig-box')).not_to_contain_text('新魚種')
    expect(page.locator('#elig-box')).not_to_contain_text('點樣拎稱號')
    expect(page.locator('#view-record')).not_to_contain_text('磅／尺相')
    expect(page.locator('#view-record')).to_contain_text('重量照片')

    for input_id, picker, container, file in (
        ('catch-photo-gallery', '#catch-upload', '#photo-preview-container', PHOTO),
        ('catch-proof', '#proof-upload', '#proof-preview-container', PROOF),
    ):
        page.locator('#' + input_id).set_input_files(file)
        expect(page.locator(picker)).to_be_hidden()
        img = page.locator(container + ' img')
        expect(img).to_be_visible()
        assert img.evaluate('img => img.src.startsWith("blob:")')
        page.locator(container).get_by_role('button', name='換一張').click()
        expect(page.locator(picker)).to_be_visible()
        expect(img).to_have_count(0)

    page.locator('#catch-photo-gallery').set_input_files(PHOTO)
    expect(page.locator('#catch-gallery-button')).to_be_hidden()
    page.locator('#catch-proof').set_input_files(PROOF)
    page.locator('#photo-preview-container').scroll_into_view_if_needed()
    screenshot(page, 'photo-preview')
    page.evaluate('resetForm()')
    expect(page.locator('#catch-upload')).to_be_visible()
    expect(page.locator('#proof-upload')).to_be_visible()

    assert page.evaluate("""async () => {
      const canvas = document.createElement('canvas');
      canvas.width = 2560; canvas.height = 1280;
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
      const original = new File([blob], 'photo.png', {type:'image/png',lastModified:123456});
      const catchFile = await stripImageMeta(original);
      const proof = await stripImageMeta(original, {maxEdge:PROOF_MAX_EDGE, quality:PROOF_JPEG_QUALITY});
      const images = await Promise.all([createImageBitmap(catchFile), createImageBitmap(proof)]);
      return images[0].width === 1920 && images[0].height === 960
        && images[1].width === 2048 && images[1].height === 1024
        && catchFile.type === 'image/jpeg' && catchFile.lastModified === original.lastModified;
    }""")

    page.evaluate("switchView('trips'); switchView('record')")
    start.click()
    expect(dialog).to_be_hidden()
    trips = page.locator('#view-trips.active')
    confirm = trips.locator('button[onclick="confirmStartTrip();"]')
    expect(trips.locator('.start-trip-btn')).to_have_count(0)
    expect(confirm).to_be_enabled()
    assert page.evaluate('state.tripPicking && !state.activeTrip && tripChecks === 2 && geoCalls === 2')
    page.evaluate('cancelTripPick()')
    expect(page.locator('#view-record.active')).to_be_visible()
    expect(dialog).to_be_hidden()
    assert page.evaluate("!state.tripPicking && !state.tripPickingFromRecord")
    page.evaluate('goToTripsHome()')
    home_start = trips.locator('.start-trip-btn')
    expect(home_start).to_be_visible()
    home_start.click()
    expect(trips.locator('#trip-gps-btn')).to_be_visible()
    expect(confirm).to_be_disabled()
    assert page.evaluate('state.tripPicking && tripChecks === 3 && geoCalls === 2')
    page.evaluate('cancelTripPick()')
    record.click()
    start.click()
    expect(dialog).to_be_hidden()
    expect(confirm).to_be_enabled()
    assert page.evaluate('state.tripPicking && !state.activeTrip && tripChecks === 4 && geoCalls === 3')
    confirm.click()
    page.wait_for_function("state.view === 'record' && state.activeTrip")
    expect(dialog).to_be_hidden()
    assert page.evaluate("state.catches.length === 0")
    assert not errors, errors
    browser.close()
print('PASS 上載同換相、壓縮、最重紀錄、行程彈框同上榜文字')
