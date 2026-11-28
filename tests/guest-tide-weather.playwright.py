# v187 guest smoke: real index.html, logged out. All supabase.co requests are recorded and aborted (nothing reaches prod).
# Proves: tide + weather render for guests; every other tab shows the download prompt; entering/using guest mode makes NO Supabase calls.
import http.server, threading, functools, os, sys, json
from playwright.sync_api import sync_playwright
root = os.environ.get('APP_ROOT') or os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
srv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(http.server.SimpleHTTPRequestHandler, directory=os.getenv('APPV218_ROOT', root)))
srv.RequestHandlerClass.log_message = lambda *a: None
threading.Thread(target=srv.serve_forever, daemon=True).start()
origin = f'http://127.0.0.1:{srv.server_port}'
SDK = """window.supabase = { createClient: () => ({
  auth: { getSession: async () => ({data:{session:null}}), onAuthStateChange: () => ({}) },
  rpc: async () => ({data:null})
}) };"""
sbreq, meteo, fails = [], [], []
def check(cond, msg): print(('PASS ' if cond else 'FAIL ') + msg); cond or fails.append(msg)
with sync_playwright() as p:
    b = p.chromium.launch(); c = b.new_context(service_workers='block'); pg = c.new_page()
    errs = []; pg.on('pageerror', lambda e: errs.append(str(e)))
    def route(r):
        u = r.request.url
        if u.startswith(origin + '/'): return r.continue_()
        if '/@supabase/supabase-js@2' in u:
            return r.fulfill(content_type='application/javascript', body=SDK)
        if 'data.weather.gov.hk' in u or 'data.gov.hk' in u: return r.abort()
        if 'supabase.co' in u: sbreq.append(u); return r.abort()
        if 'open-meteo' in u:
            meteo.append(u)
            # Fixed weather keeps this guest navigation test independent of external API availability.
            current = {'time':'2026-11-02T12:00', 'temperature_2m':24, 'relative_humidity_2m':70,
                       'precipitation':0, 'weather_code':1, 'wind_speed_10m':12, 'wind_direction_10m':90, 'pressure_msl':1015, 'cloud_cover':20}
            data = {'current':current, 'hourly':{'time':[f'2026-11-02T{hour:02d}:00' for hour in range(24)],
                    **{key:[value]*24 for key,value in current.items() if key != 'time'}}}
            count = len(u.split('latitude=')[1].split('&')[0].split(','))
            return r.fulfill(status=200, headers={'access-control-allow-origin':'*'}, content_type='application/json', body=json.dumps([data]*count if count > 1 else data))
        r.abort()
    pg.route('**/*', route)
    pg.goto(origin + '/index.html'); pg.wait_for_timeout(3000)
    before = list(sbreq)
    check(pg.locator('text=唔登入，先睇潮汐同天氣').count() == 1, 'login screen shows guest button')
    pg.click('text=唔登入，先睇潮汐同天氣'); pg.wait_for_timeout(1500)
    check(pg.locator('#view-home.active').count() == 1, 'guest lands on home')
    pg.locator('#view-home .ui-summary-link').click()
    check(pg.evaluate("document.querySelector('#view-weather').innerText.includes('潮')") and pg.locator('#view-weather .guest-login-prompt').count() == 0, 'tide renders')
    pg.evaluate("switchWeatherTab('weather')"); pg.wait_for_selector('.weather-card')
    check(pg.locator('#view-weather .guest-login-prompt').count() == 0 and len(pg.evaluate("document.querySelector('#view-weather').innerText")) > 50, 'weather renders')
    pg.screenshot(path='/tmp/guest-weather.png')
    pg.click('.weather-card-action >> nth=0'); pg.wait_for_timeout(800)
    check(pg.locator('#view-map .guest-login-prompt').count() == 1, '「在地圖上顯示位置」 -> download prompt')
    pg.evaluate("switchWeatherTab('weather')"); pg.wait_for_timeout(500)
    pg.locator('.nav-item[data-view="map"]').click(); pg.wait_for_timeout(500)
    check(pg.locator('#view-map .guest-login-prompt').count() == 1, '釣點 nav -> download prompt')
    for v in ['my', 'trips', 'record', 'leaderboard']:
        if v == 'trips':
            pg.locator('.nav-item[data-view="home"]').click()
            pg.get_by_role('button', name='快速釣魚').click()
        else:
            pg.click(f'.nav-item[data-view="{v}"]')
        pg.wait_for_timeout(800)
        prompt = pg.locator(f'#view-{v} .guest-login-prompt')
        check(prompt.count() == 1 and '呢個功能要用釣港 App' in prompt.inner_text(), f'{v} -> download prompt')
        check(prompt.get_by_role('link', name='iPhone 下載釣港 App').get_attribute('href') ==
              'https://apps.apple.com/hk/app/id6829719028', f'{v} -> desktop App Store link')
        check(prompt.get_by_role('button', name='已有帳戶？登入').is_visible(), f'{v} -> login remains available')
    pg.locator('.nav-item[data-view="my"]').click()
    pg.locator('#view-my .guest-login-prompt').get_by_role('button', name='已有帳戶？登入').click()
    pg.wait_for_selector('#auth-google-btn')
    check(pg.locator('#auth-google-btn').count() == 1, '我的 → 已有帳戶？登入 → login screen')
    after = sbreq[len(before):]
    b.close()
print('supabase requests on initial load (pre-existing, aborted):', [u.split('?')[0].split('.co')[1] for u in before])
print('supabase requests during guest mode:', after)
print('open-meteo requests:', len(meteo), 'page errors:', errs)
check(after == [], 'no Supabase calls in guest mode')
check(not errs, 'no page errors')
sys.exit(1 if fails else 0)
