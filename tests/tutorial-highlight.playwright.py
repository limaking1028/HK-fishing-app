"""Offline tutorial regression: python tests/tutorial-highlight.playwright.py.
Optional SHOT_DIR writes mobile screenshots; no backend requests are allowed.
"""
from datetime import datetime
import functools
import http.server
import os
from pathlib import Path
import threading
from playwright.sync_api import expect, sync_playwright

ROOT = Path(os.environ.get('APPV218_ROOT', Path(__file__).resolve().parents[1]))
class Handler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass
server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(Handler, directory=str(ROOT)))
threading.Thread(target=server.serve_forever, daemon=True).start()
URL = f'http://127.0.0.1:{server.server_port}'
SHOT_DIR = os.environ.get('SHOT_DIR')

def check_target(pg, step):
    pg.wait_for_function("""step => {
      if (state.tutorial?.step !== step) return false;
      const el = tutorialTarget(), card = document.getElementById('tut-card');
      if (!el?.classList.contains('tut-target') || getComputedStyle(el).outlineColor !== 'rgb(255, 224, 102)') return false;
      const r = card.getBoundingClientRect();
      const vv = window.visualViewport, top = vv?.offsetTop || 0;
      const target = el.getBoundingClientRect();
      const separated = target.bottom <= r.top || target.top >= r.bottom;
      return separated && r.top >= top && r.bottom <= top + (vv?.height || innerHeight);
    }""", arg=step)
    actual = pg.evaluate('''() => {
      const target = tutorialTarget(), card = document.getElementById('tut-card');
      const r = target && target.getBoundingClientRect(), c = card.getBoundingClientRect();
      const vv = window.visualViewport;
      return {step:state.tutorial.step,
        count:document.querySelectorAll('.tut-target').length,
        correct:!!target && target.classList.contains('tut-target'),
        old:!!document.querySelector('#tut-d1,#tut-d2,#tut-d3,#tut-d4,#tut-ring'),
        inView:r && r.top >= (vv ? vv.offsetTop : 0) && r.bottom <= (vv ? vv.offsetTop + vv.height : innerHeight),
        hint:document.getElementById('tut-hint').textContent === tutorialHint(),
        visible:!card.hidden && c.top >= (vv ? vv.offsetTop : 0) && c.bottom <= (vv ? vv.offsetTop + vv.height : innerHeight),
        overlap:r && r.left < c.right && r.right > c.left && r.top < c.bottom && r.bottom > c.top,
        dim:document.getElementById('tut-dim').hidden,
        color:getComputedStyle(target).outlineColor, outline:getComputedStyle(target).outlineWidth, animation:getComputedStyle(target).animationName};
    }''')
    assert actual['step'] == step, actual
    expect(pg.locator('#tut-count')).to_have_text(f'{step}/7')
    assert actual['count'] == 1 and actual['correct'] and not actual['old'], actual
    assert actual['outline'] == '3px' and actual['color'] == 'rgb(255, 224, 102)', actual
    assert actual['hint'] and actual['visible'] and actual['dim'] and not actual['overlap'], actual
    if step == 7:
        assert actual['inView'], actual
    pg.evaluate('''() => {
      document.getElementById('main').scrollBy(0, 45);
      window.scrollBy(0, 45); document.scrollingElement.scrollTop += 20;
    }''')
    pg.wait_for_function("tutorialTarget().classList.contains('tut-target') && document.querySelectorAll('.tut-target').length === 1")
    expect(pg.locator('#tut-card')).to_be_visible()
    if step in (1, 2, 3, 4):
        old = pg.locator('.tut-target').element_handle()
        pg.evaluate('renderHomeView()' if step == 1 else 'renderTripsView()')
        assert not old.evaluate('el => el.isConnected')
        pg.wait_for_function("tutorialTarget().classList.contains('tut-target') && document.querySelectorAll('.tut-target').length === 1")
    pg.evaluate('tutorialPaint()')
    pg.wait_for_function("tutorialTarget().classList.contains('tut-target')")
    names = ['quick-fish', 'method', 'bait', 'start', 'photo', 'species', 'submit']
    size = pg.viewport_size
    if size == {'width': 390, 'height': 844} or (size == {'width': 360, 'height': 740} and step in (1, 2, 4, 7)):
        suffix = '-360' if size['width'] == 360 else ''
        shot(pg, f'tutorial-{step}of7-{names[step-1]}{suffix}')


def shot(pg, name):
    if SHOT_DIR:
        path = Path(SHOT_DIR)
        path.mkdir(parents=True, exist_ok=True)
        pg.screenshot(path=path / f'{name}.png', scale='css')


def check_touch_gestures(pg):
    pg.wait_for_timeout(350)
    result = pg.evaluate("""() => {
      const nav = document.querySelector('#bottom-nav [data-view="community"]');
      const card = document.getElementById('tut-card');
      const before = JSON.stringify([state.view, state.tutorial.step]);
      function send(type, y) {
        const touch = new Touch({identifier:1, target:nav, clientX:200, clientY:y});
        const event = new TouchEvent(type, {bubbles:true, cancelable:true,
          touches:type === 'touchend' ? [] : [touch], changedTouches:[touch]});
        return nav.dispatchEvent(event);
      }
      const startAllowed = send('touchstart', 200);
      const moveAllowed = send('touchmove', 260);
      const scrollEndAllowed = send('touchend', 260);
      const scrollNudge = card.classList.contains('tut-nudge');
      const scrollUnchanged = JSON.stringify([state.view, state.tutorial.step]) === before;
      send('touchstart', 200);
      const tapAllowed = send('touchend', 200);
      const tapNudge = card.classList.contains('tut-nudge');
      const tapUnchanged = JSON.stringify([state.view, state.tutorial.step]) === before;
      return {startAllowed, moveAllowed, scrollEndAllowed, scrollNudge, scrollUnchanged,
        tapAllowed, tapNudge, tapUnchanged};
    }""")
    assert result == dict(startAllowed=True, moveAllowed=True, scrollEndAllowed=True,
                          scrollNudge=False, scrollUnchanged=True, tapAllowed=False,
                          tapNudge=True, tapUnchanged=True), result
    pg.wait_for_timeout(350)

def check_lock(pg):
    before = pg.evaluate('({view:state.view, step:state.tutorial.step})')
    nav = pg.locator('#bottom-nav [data-view="community"]')
    assert nav.evaluate("""el => {
      el.click();
      return document.getElementById('tut-card').classList.contains('tut-nudge');
    }""")
    assert pg.evaluate('({view:state.view, step:state.tutorial.step})') == before
    pg.evaluate("""() => {
      const input = document.createElement('input'); input.id = 'outside-input';
      document.body.appendChild(input); input.focus();
    }""")
    assert not pg.locator('#outside-input').evaluate('el => el === document.activeElement')
    for name in ['click', 'mousedown', 'touchend', 'pointerup']:
        assert pg.locator('#outside-input').evaluate('(el, name) => !el.dispatchEvent(new Event(name, {bubbles:true, cancelable:true}))', name)
    for key in ['Enter', ' ']:
        assert pg.locator('#outside-input').evaluate('(el, key) => !el.dispatchEvent(new KeyboardEvent("keydown", {key, bubbles:true, cancelable:true}))', key)
    pg.evaluate("document.getElementById('outside-input').remove()")
    # Visible dialogs stay operable, including nested controls.
    assert pg.evaluate("""() => {
      const modal = document.createElement('div'); modal.className = 'modal-overlay show';
      modal.innerHTML = '<button>OK</button>'; document.body.appendChild(modal);
      const allowed = modal.firstChild.dispatchEvent(new MouseEvent('click', {bubbles:true, cancelable:true}));
      modal.remove(); return allowed;
    }""")
    # A real wheel scroll still reaches the active page during the lock.
    pg.evaluate("""() => {
      const pad = document.createElement('div');
      pad.id = 'tutorial-scroll-fixture';
      pad.style.height = '1800px';
      document.querySelector('.view.active').appendChild(pad);
      document.getElementById('main').scrollTop = 0;
      window.scrollTo(0, 0);
    }""")
    pg.mouse.move(pg.viewport_size['width']/2, 180)
    pg.mouse.wheel(0, 150)
    pg.wait_for_function("window.scrollY > 0 || document.getElementById('main').scrollTop > 0")
    pg.evaluate("document.getElementById('tutorial-scroll-fixture').remove(); tutorialPaint()")

def check_blocked_uploads(pg):
    choosers = []
    handler = lambda chooser: choosers.append(chooser)
    pg.on('filechooser', handler)
    try:
        nudged = pg.locator('#catch-gallery-button').evaluate("""el => {
          el.dispatchEvent(new MouseEvent('click', {bubbles:true, cancelable:true, composed:true}));
          return document.getElementById('tut-card').classList.contains('tut-nudge');
        }""")
        pg.wait_for_timeout(50)
        assert nudged and not choosers and pg.evaluate('state.tutorial.step') == 5
        for input_id in ['catch-proof', 'catch-photo-gallery']:
            pg.wait_for_timeout(350)
            nudged = pg.evaluate("""id => {
              document.getElementById(id).click();
              return document.getElementById('tut-card').classList.contains('tut-nudge');
            }""", input_id)
            pg.wait_for_timeout(50)
            assert nudged and not choosers and pg.evaluate('state.tutorial.step') == 5
    finally:
        pg.remove_listener('filechooser', handler)
    pg.wait_for_timeout(350)

def choose_upload(pg, selector, input_id, action, photo):
    with pg.expect_file_chooser() as pending:
        getattr(pg.locator(selector).first, action)()
    chooser = pending.value
    assert chooser.element.get_attribute('id') == input_id
    assert not pg.locator('#tut-card').evaluate("el => el.classList.contains('tut-nudge')")
    chooser.set_files(photo)

def clean(pg):
    assert pg.evaluate("!document.querySelector('.tut-target') && document.getElementById('tut-layer').hidden")

with sync_playwright() as p:
    browser = p.chromium.launch(**({'executable_path':os.environ['CHROMIUM']} if os.environ.get('CHROMIUM') else {}))
    for width, height, touch in [(375, 667, False), (360, 740, True), (390, 844, True)]:
        ctx = browser.new_context(viewport={'width':width,'height':height}, is_mobile=touch, has_touch=touch, service_workers='block', timezone_id='Asia/Hong_Kong')
        action = 'tap' if touch else 'click'
        pg = ctx.new_page()
        errors = []
        pg.on('pageerror', lambda e: errors.append(str(e)))
        # Including supabase.co: neither the real SDK nor any external API is contacted.
        pg.route('**/*', lambda r: r.continue_() if r.request.url.startswith(URL + '/') else r.abort())
        pg.add_init_script("""
          window.supabase = {createClient() {
            return {
              auth: {getSession: async () => ({data:{session:null}}),
                onAuthStateChange: () => ({data:{subscription:{unsubscribe(){}}}})},
              rpc: async () => ({data:null}),
              from() {
                const query = {select:()=>query, eq:()=>query, order:()=>query, limit:()=>query,
                  maybeSingle:async()=>({data:null}), then:resolve=>resolve({data:[]})};
                return query;
              }
            };
          }};
          window.practiceGeoCalls = 0;
          Object.defineProperty(navigator, 'geolocation', {value: {
            getCurrentPosition(_ok, fail) { practiceGeoCalls++; fail({code:1}); },
            watchPosition(_ok, fail) { practiceGeoCalls++; fail({code:1}); }
          }});
          localStorage.setItem('hk-fishing-analytics-consent','no');
          localStorage.setItem('sw-cleared-v106','1');
          localStorage.setItem('hkf-tutorial-seen','1');
        """)
        pg.clock.set_fixed_time(datetime.fromisoformat('2026-11-28T10:00:00+08:00'))
        pg.goto(URL + '/index.html')
        pg.wait_for_selector('#auth-google-btn', state='attached')
        pg.evaluate("""state.user={id:'tutorial-test'}; window.HKF?.setOwner(state.user.id);
          state.catches=[]; state.trips=[]; showApp(); setupGlobalHandlers(); startTutorial();""")
        check_target(pg, 1)
        if width == 390:
            shot(pg, 'tutorial-home-day')
            pg.clock.set_fixed_time(datetime.fromisoformat('2026-11-28T20:00:00+08:00'))
            pg.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
            shot(pg, 'tutorial-home-night')
            pg.clock.set_fixed_time(datetime.fromisoformat('2026-11-28T10:00:00+08:00'))
            pg.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
        check_touch_gestures(pg)
        check_lock(pg)
        pg.locator('#view-home .ui-quick-action').click()
        check_target(pg, 2)
        expect(pg.locator('#trip-gps-btn')).to_be_disabled()
        expect(pg.locator('#trip-gps-status')).to_contain_text('教學位置')
        assert pg.evaluate('practiceGeoCalls === 0 && state.tripPickingLat === null && state.tripPickingLng === null')
        if width == 390:
            shot(pg, 'tutorial-gps-denied')
        pg.locator('#trip-method-select').select_option('')
        check_target(pg, 2)
        pg.set_viewport_size({'width':width, 'height':440})
        pg.wait_for_function("tutorialTarget()?.classList.contains('tut-target')")
        check_target(pg, 2)
        pg.set_viewport_size({'width':width, 'height':height})
        pg.locator('#trip-method-select').select_option(index=1)
        check_target(pg, 3)
        pg.locator('#trip-bait-select').select_option(index=1)
        check_target(pg, 4)
        pg.locator('#view-trips button[onclick="confirmStartTrip();"]').click()
        check_target(pg, 5)
        expect(pg.locator('#record-trip-dialog')).to_be_hidden()
        expect(pg.locator('.catch-weight-later[open], .catch-defaults[open]')).to_have_count(0)
        # Force a visible target beside the bottom card: the card must move above it.
        pg.evaluate("""() => {
          const target = tutorialTarget(), r = target.getBoundingClientRect();
          target.style.transform = 'translateY(' + (innerHeight - 90 - r.bottom) + 'px)';
          tutorialPlace(target);
        }""")
        assert pg.evaluate("document.getElementById('tut-card').getBoundingClientRect().bottom < tutorialTarget().getBoundingClientRect().top")
        pg.evaluate("tutorialTarget().style.transform = ''; tutorialPaint()")
        pg.wait_for_timeout(100)
        photo={'name':'practice.svg','mimeType':'image/svg+xml','buffer':b'<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10" fill="teal"/></svg>'}
        check_blocked_uploads(pg)
        with pg.expect_file_chooser() as canceled:
            getattr(pg.locator('#catch-upload'), action)()
        assert canceled.value.element.get_attribute('id') == 'catch-photo'
        canceled.value.set_files([])
        check_target(pg, 5)
        choose_upload(pg, '#catch-upload', 'catch-photo', action, photo)
        check_target(pg, 6)
        pg.locator('#species-selector .sp-card').first.click()
        check_target(pg, 7)
        pg.locator('#view-record button[onclick="submitCatch()"]').click()
        done = pg.locator('#tut-done')
        expect(done).to_be_in_viewport(ratio=1)
        expect(done.locator('#tut-done-note')).to_have_text('之後可以喺我的行程補重量，有磅相先計重量王者')
        expect(pg.locator('#tut-card')).to_be_hidden()
        assert pg.evaluate("!document.querySelector('.tut-target') && !document.getElementById('tut-dim').hidden")
        if width == 390:
            shot(pg, 'tutorial-done-card')
        pg.locator('#tut-done-btn').click()
        assert pg.evaluate("state.view === 'my' && practiceGeoCalls === 0")
        clean(pg)
        pg.evaluate('startTutorial()')
        check_target(pg, 1)
        pg.locator('#tut-skip').click()
        clean(pg)
        pg.locator('#bottom-nav [data-view="community"]').click()
        assert pg.evaluate("state.view === 'community' && !tutorialLockInstalled")
        pg.evaluate("switchView('leaderboard')")
        expect(pg.locator('#view-community').get_by_role('button', name='排行榜', exact=True)).to_have_attribute('aria-pressed', 'true')
        # Reduced motion applies to the actual highlight, too.
        pg.emulate_media(reduced_motion='reduce')
        pg.evaluate('startTutorial()')
        check_target(pg, 1)
        assert pg.evaluate("getComputedStyle(tutorialTarget()).animationName") == 'none'
        check_touch_gestures(pg)
        check_lock(pg)
        pg.evaluate('tutorialHide()')
        clean(pg)
        assert not errors, errors
        print(f'PASS {width}x{height}: {action} filechooser 5→6, cancel and retry / blocked gallery and proof / steps 1–7 / zero GPS / scroll / DOM replacement / keyboard resize / done / skip / hide / reduced motion')
        ctx.close()
    browser.close()
server.shutdown()
