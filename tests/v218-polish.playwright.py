"""離線驗收 v218。設 SHOT_DIR 可輸出三張 390×844 截圖。"""
import functools
import re
import http.server
import os
from pathlib import Path
import threading

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
PHOTO = ROOT / 'photos/黑鱲.webp'
PROOF = ROOT / 'photos/白鱲.webp'


class Handler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass


def screenshot(page, name):
    directory = os.environ.get('SHOT_DIR')
    if directory:
        target = Path(directory)
        target.mkdir(parents=True, exist_ok=True)
        page.screenshot(path=target / f'{name}-390x844.png', animations='disabled', scale='css')


def check_record_card(page):
    page.evaluate("""() => {
      state.catches = [{
        id: 'v218-fish', species: '黑鱲', weight: 2.5, length: 40, isMine: true,
        spot: '西貢公眾碼頭近防波堤一帶', date: '2026-11-21', time: '10:05',
        photoUrl: '/photos/黑鱲.webp'
      }];
      weightLib.setPref('jin');
      switchView('my');
    }""")
    card = page.locator('.biggest-card')
    canvas = card.locator('canvas')
    expect(canvas).to_have_count(1)
    expect(card.locator('.biggest-species')).to_have_text('黑鱲')
    expect(card.locator('.biggest-weight')).to_have_text('4.1 斤')
    photo = card.locator('img')
    expect(photo).to_have_js_property('complete', True)
    assert photo.evaluate('img => img.naturalWidth > 0')
    assert card.evaluate("""el => {
      const info = el.querySelector('.biggest-info');
      const photo = el.querySelector('img');
      return getComputedStyle(el).backgroundColor === 'rgba(0, 0, 0, 0)'
        && getComputedStyle(el).boxShadow === 'none'
        && getComputedStyle(info).textAlign === 'left'
        && info.getBoundingClientRect().right <= photo.getBoundingClientRect().left
        && getComputedStyle(photo).objectFit === 'cover';
    }""")
    card.scroll_into_view_if_needed()
    # The log now animates a fish in the stats strip as well as the biggest card.
    page.wait_for_function('fishPaints.size === 2 && fishFrame.pending.size === 2')
    assert canvas.evaluate('c => c.width === Math.round(c.clientWidth * 1.5)')
    screenshot(page, 'v218-record-card')

    page.set_viewport_size({'width': 375, 'height': 667})
    page.evaluate("""() => {
      state.catches[0].spot = '西貢公眾碼頭近防波堤'.repeat(8);
      renderMyView();
    }""")
    assert card.evaluate("""el => {
      const meta = el.querySelector('.biggest-meta');
      return meta.clientWidth === meta.scrollWidth && document.documentElement.scrollWidth <= 375;
    }""")
    page.set_viewport_size({'width': 390, 'height': 844})

    page.evaluate("""() => {
      fishPaints.clear();
      for (let i = 0; i < 5; i++) renderMyView();
    }""")
    expect(canvas).to_have_count(1)
    card.scroll_into_view_if_needed()
    page.wait_for_function('fishPaints.size === 2 && fishFrame.pending.size === 2')
    assert canvas.evaluate('c => fishPaints.has(c)')
    card.evaluate("el => el.style.marginTop = '100vh'")
    page.wait_for_function('fishFrame.pending.size === 1')
    card.evaluate("el => el.style.marginTop = ''")
    card.scroll_into_view_if_needed()
    page.wait_for_function('fishFrame.pending.size === 2')
    for tab, pending in [('pokedex', 0), ('stats', 1)]:
        page.evaluate("tab => setMySubTab(tab)", tab)
        expect(canvas).to_have_count(0)
        page.wait_for_function('count => fishFrame.pending.size === count', arg=pending)
        page.evaluate("setMySubTab('log')")
        card.scroll_into_view_if_needed()
        page.wait_for_function('fishFrame.pending.size === 2')

    page.evaluate("""() => {
      Object.defineProperty(document, 'hidden', {configurable: true, value: true});
      document.dispatchEvent(new Event('visibilitychange'));
    }""")
    assert page.evaluate('fishFrame.pending.size') == 0
    page.evaluate("""() => {
      delete document.hidden;
      document.dispatchEvent(new Event('visibilitychange'));
    }""")
    page.wait_for_function('fishFrame.pending.size === 2')
    page.emulate_media(reduced_motion='reduce')
    page.wait_for_function('fishFrame.pending.size === 0')
    page.evaluate('fishFrame.requested = 0; fishPaints.clear(); renderMyView()')
    card.scroll_into_view_if_needed()
    page.wait_for_function('fishPaints.size === 2')
    page.wait_for_timeout(150)
    assert page.evaluate('fishFrame.requested') == 0

    page.emulate_media(reduced_motion='no-preference')
    page.evaluate('state.catches = []; renderMyView()')
    expect(canvas).to_have_count(1)
    card.scroll_into_view_if_needed()
    page.wait_for_function('fishFrame.pending.size === 2')
    screenshot(page, 'v218-empty-card')
    card.get_by_role('button', name='記錄第一條魚').click()
    expect(page.locator('#view-trips')).to_have_class(re.compile(r'\bactive\b'))
    assert page.evaluate('fishFrame.pending.size') == 0


def check_photos(page):
    page.locator('#bottom-nav [data-view=record]').click()
    page.locator('#record-trip-dialog').get_by_role('button', name='取消').click()
    catch_pick = page.locator('#catch-upload')
    gallery = page.locator('#catch-gallery-button')
    proof_pick = page.locator('#proof-upload')
    catch_preview = page.locator('#photo-preview-container')
    proof_preview = page.locator('#proof-preview-container')
    expect(catch_pick).to_be_visible()
    expect(gallery).to_be_visible()
    expect(proof_pick).to_be_visible()
    page.locator('#catch-photo').set_input_files(PHOTO)
    expect(catch_pick).to_be_hidden()
    expect(gallery).to_be_hidden()
    expect(catch_preview.locator('img')).to_have_js_property('complete', True)
    assert catch_preview.locator('img').get_attribute('src').startswith('blob:')
    assert catch_preview.locator('img').evaluate('img => img.naturalWidth > 0')
    catch_preview.get_by_role('button', name='換一張').click()
    expect(catch_pick).to_be_visible()
    expect(gallery).to_be_visible()
    assert page.evaluate('getPhotoFile() === null && state.photoAgeSec === null')

    page.evaluate("""() => {
      const input = document.getElementById('catch-photo-gallery');
      const transfer = new DataTransfer();
      transfer.items.add(new File(['內容'], '舊相.jpg', {type:'image/jpeg', lastModified:Date.now() - 1830e3}));
      input.files = transfer.files;
      input.dispatchEvent(new Event('change', {bubbles:true}));
    }""")
    assert page.evaluate('state.photoAgeSec >= 1830')
    expect(page.locator('#elig-box')).to_contain_text('照片唔係即時影')
    expect(catch_preview).to_contain_text('舊相.jpg')
    expect(catch_pick).to_be_hidden()
    expect(gallery).to_be_hidden()
    catch_preview.get_by_role('button', name='換一張').click()
    expect(page.locator('#elig-box')).to_contain_text('冇附照片')

    page.locator('#catch-photo-gallery').set_input_files(PHOTO)
    page.locator('#catch-proof').set_input_files(PROOF)
    expect(proof_pick).to_be_hidden()
    expect(proof_preview.locator('img')).to_have_js_property('complete', True)
    assert proof_preview.locator('img').evaluate('img => img.naturalWidth > 0')
    expect(page.locator('#elig-box')).to_contain_text('✓ 重量照片')
    proof_preview.get_by_role('button', name='換一張').click()
    expect(proof_pick).to_be_visible()
    expect(page.locator('#elig-box')).to_contain_text('○ 重量照片')
    catch_preview.evaluate("el => el.parentElement.scrollIntoView({block:'start', behavior:'instant'})")
    screenshot(page, 'v218-photo-preview')
    page.locator('#catch-proof').set_input_files(PROOF)
    page.evaluate('resetForm()')
    expect(catch_pick).to_be_visible()
    expect(gallery).to_be_visible()
    expect(proof_pick).to_be_visible()
    expect(page.get_by_role('button', name='換一張')).to_have_count(0)


def check_compression(page):
    dimensions = page.evaluate("""async () => {
      const source = document.createElement('canvas');
      source.width = 1280;
      source.height = 2560;
      const input = new File([await new Promise(resolve => source.toBlob(resolve))], '原相.png');
      const outputs = await Promise.all([
        stripImageMeta(input),
        stripImageMeta(input, {maxEdge:PROOF_MAX_EDGE, quality:PROOF_JPEG_QUALITY})
      ]);
      return Promise.all(outputs.map(async file => {
        const bitmap = await createImageBitmap(file);
        const size = [bitmap.width, bitmap.height, file.type];
        bitmap.close();
        return size;
      }));
    }""")
    assert dimensions == [[960, 1920, 'image/jpeg'], [1024, 2048, 'image/jpeg']], dimensions


with http.server.ThreadingHTTPServer(
    ('127.0.0.1', 0), functools.partial(Handler, directory=str(ROOT))
) as server, sync_playwright() as p:
    threading.Thread(target=server.serve_forever, daemon=True).start()
    origin = f'http://127.0.0.1:{server.server_port}'
    browser = p.chromium.launch()
    page = browser.new_page(viewport={'width':390, 'height':844}, device_scale_factor=2,
                            is_mobile=True, has_touch=True, locale='zh-HK', service_workers='block')
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.route('**/*', lambda route: route.continue_() if route.request.url.startswith(origin + '/') else route.abort())
    page.add_init_script("""(() => {
      window.fishPaints = new Map();
      window.fishFrame = {pending:new Set(), requested:0};
      const clear = CanvasRenderingContext2D.prototype.clearRect;
      CanvasRenderingContext2D.prototype.clearRect = function (...args) {
        if (this.canvas.matches('.biggest-fish, .stats-fish')) {
          fishPaints.set(this.canvas, (fishPaints.get(this.canvas) || 0) + 1);
        }
        return clear.apply(this, args);
      };
      const raf = window.requestAnimationFrame.bind(window);
      const cancel = window.cancelAnimationFrame.bind(window);
      window.requestAnimationFrame = callback => {
        if (callback.name !== 'tick') return raf(callback);
        fishFrame.requested++;
        const id = raf(time => { fishFrame.pending.delete(id); callback(time); });
        fishFrame.pending.add(id);
        return id;
      };
      window.cancelAnimationFrame = id => { fishFrame.pending.delete(id); cancel(id); };
      localStorage.setItem('hk-fishing-analytics-consent', 'no');
      localStorage.setItem('sw-cleared-v106', '1');
    })()""")
    page.goto(origin + '/index.html')
    page.evaluate("state.user={id:'v218-fixture'}; showApp(); setupGlobalHandlers();")
    check_record_card(page)
    check_photos(page)
    check_compression(page)
    assert not errors, errors
    browser.close()
print('PASS v218 記錄卡、示範卡、動畫生命週期、相片預覽同壓縮')
