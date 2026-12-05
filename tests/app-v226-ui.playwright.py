"""Offline v226 acceptance for source and generated iOS www."""
from functools import partial
from http.server import ThreadingHTTPServer
import os
from pathlib import Path
import re
import runpy
from threading import Thread
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


V218 = runpy.run_path(str(Path(__file__).with_name('app-v218-post-trip.playwright.py')))
P2 = V218['P2']
ROOT = V218['APP_ROOT']
SHOTS = os.getenv('APPV226_SHOTS')
VERSION = 'v226'
ASSET_REVISIONS = {
    **dict.fromkeys(('community.js', 'text-size.js'), 'polish1205-review'),
    **dict.fromkeys(('merchants.js', 'ui.css', 'ui-styleguide.js'), 'polish1205b-review'),
}
ACTIVE = {'id': 'v226-active', 'user_id': P2['PROFILE']['id'], 'spot': '示範釣點',
          'started_at': '2026-11-15T02:30:00Z', 'ended_at': None}
NO_BANNER = re.compile('頭 100|仲剩.*名額|釣港開幕')
SW_FIXTURE = """() => {
  const workers = new EventTarget();
  workers.controller = {scriptURL: new URL('sw.js?v=v225', location).href};
  workers.register = async url => { window.fixtureSWUrl = url; };
  Object.defineProperty(navigator, 'serviceWorker', {value:workers});
  window.claimFixtureSW = () => {
    workers.controller = {scriptURL: new URL('sw.js?v=v226', location).href};
    workers.dispatchEvent(new Event('controllerchange'));
  };
}"""


def versioned_asset(url):
    return url.query == 'v=' + ASSET_REVISIONS.get(url.path.rsplit('/', 1)[-1], VERSION)


def check_asset_source():
    html = (ROOT / 'index.html').read_text()
    assert f"const APP_VERSION = '{VERSION}';" in html
    assets = re.findall(r'''['"](\./lib/[\w-]+\.(?:js|css)(?:\?[^'"\s]+)?)['"]''', html)
    assert assets and all(versioned_asset(urlsplit(asset)) for asset in assets), assets
    assert {'./lib/ui.css', './lib/tides.js', './lib/ui-styleguide.js'} <= {urlsplit(a).path for a in assets}
    assert re.findall(r"workers\.register\('([^']+)'\)", html) == [f'sw.js?v={VERSION}']


def make_page(browser, origin, *, active=False, stale=False, worker=False, **options):
    documents = []
    assets = []

    def configure(page):
        V218['configure_ios'](page)
        def record_request(request):
            url = urlsplit(request.url)
            if request.resource_type == 'document' and url.path == '/index.html':
                documents.append(request.url)
            if request.url.startswith(origin + '/lib/') and url.path.endswith(('.js', '.css')):
                assets.append(url)

        page.on('request', record_request)
        if worker:
            page.add_init_script(f'({SW_FIXTURE})()')
        if stale:
            if stale == 'version':
                script = (ROOT / 'lib/trips.js').read_text().replace(f"version: '{VERSION}'", "version: 'v225'")
            elif old_path := os.getenv('APPV226_OLD_TRIPS'):
                script = Path(old_path).read_text()
            else:
                script = (ROOT / 'lib/trips.js').read_text()
                script = script.replace('    autoEndMs,\n', '').replace(f"    version: '{VERSION}',\n", '')
            page.route('**/lib/trips.js?*', lambda route: route.fulfill(body=script, content_type='application/javascript'))

    if active:
        P2['TRIPS'].append(ACTIVE)
    try:
        page, check = P2['make_page'](browser, origin, (390, 844), configure=configure, **options)
    finally:
        if active:
            P2['TRIPS'].remove(ACTIVE)
    check['assets'] = assets
    return page, check, documents


def shot(page, name):
    if SHOTS:
        folder = Path(SHOTS)
        folder.mkdir(parents=True, exist_ok=True)
        expect(page.locator('.view.active.fade-in, #toast.show')).to_have_count(0)
        page.screenshot(path=folder / f'{name}-390x844.png', animations='disabled', scale='css')


def assert_offline(check):
    assert not check['errors'] and not check['supabase'], check
    assets = check['assets']
    assert '/lib/trips.js' in {url.path for url in assets}, assets
    assert all(versioned_asset(url) for url in assets), assets


def active_action(browser, origin, *, stale=False):
    page, check, documents = make_page(browser, origin, active=True, stale=stale)
    home = P2['active_view'](page, 'home')
    if stale:
        expect(page.locator('#toast.show')).to_have_text('App 檔案版本未同步，請手動重新整理')
        assert len(documents) == 2, documents
        if stale == 'version':
            assert page.evaluate("typeof tripsLib.autoEndMs === 'function' && tripsLib.version === 'v225'")
        else:
            assert page.evaluate("typeof tripsLib.autoEndMs === 'undefined'")
    else:
        assert len(documents) == 1, documents
        assert page.evaluate('tripsLib.version === APP_VERSION')
    home.get_by_role('button', name='繼續行程').click()
    expect(P2['active_view'](page, 'trips').get_by_text('行程進行中', exact=True)).to_be_visible()
    assert page.evaluate('state.activeTrip?.id') == ACTIVE['id']
    assert_offline(check)
    assert len(documents) == (2 if stale else 1), documents
    page.context.close()


def check_worker(browser, origin):
    page, check, documents = make_page(browser, origin, worker=True)
    P2['active_view'](page, 'home')
    assert page.evaluate('fixtureSWUrl') == f'sw.js?v={VERSION}'
    with page.expect_navigation(wait_until='domcontentloaded'):
        page.evaluate('setTimeout(claimFixtureSW, 0)')
    P2['active_view'](page, 'home')
    page.evaluate('claimFixtureSW()')
    assert page.evaluate("!appReloadRequested")
    assert len(documents) == 2, documents
    assert_offline(check)
    page.context.close()


def check_guest(browser, origin):
    page, check, _ = make_page(browser, origin, logged_in=False, path='?c=' + P2['TOKEN'])
    expect(page.locator('#login-screen .login-subtitle')).to_be_visible()
    share = page.locator('#import-modal')
    expect(share).to_be_visible()
    expect(share).not_to_contain_text(NO_BANNER)
    expect(page.locator('.founder-banner-slot, .founder-banner')).to_have_count(0)
    share.get_by_role('button', name='先睇潮汐同天氣').click()
    page.locator('#bottom-nav [data-view="home"]').click()
    P2['active_view'](page, 'home').get_by_role('button', name='快速釣魚').click()
    expect(P2['active_view'](page, 'trips').locator('.guest-login-prompt')).to_be_visible()
    assert_offline(check)
    page.context.close()


def check_start(page):
    home = P2['active_view'](page, 'home')
    shot(page, 'home')
    page.evaluate(V218['STORE'])
    page.evaluate("""() => {
      const from = sb.from;
      window.tripInsertAttempts = 0;
      sb.from = table => {
        const query = from(table);
        if (table === 'fishing_trips') query.insert = () => {
          tripInsertAttempts++;
          return {select: () => ({single: async () => ({error: {
            code:'invalid_trip_start', message:'invalid_trip_start'
          }})})};
        };
        return query;
      };
    }""")
    home.get_by_role('button', name='快速釣魚').click()
    trips = P2['active_view'](page, 'trips')
    expect(trips.locator('#trip-gps-status')).to_contain_text('示範釣點')
    assert page.evaluate('tripInsertAttempts === 0')
    shot(page, 'quick-fishing-picker')
    trips.get_by_role('button', name='開始行程', exact=False).click()
    expect(page.locator('#toast.show')).to_have_text('建立行程失敗：invalid_trip_start')
    assert page.evaluate('tripInsertAttempts === 1 && state.tripPicking && !state.activeTrip')


def check_founder(page):
    page.locator('#bottom-nav [data-view="my"]').click()
    view = P2['active_view'](page, 'my')
    expect(view.get_by_text('歡迎加入釣港', exact=True)).to_be_visible()
    expect(view).not_to_contain_text(NO_BANNER)
    expect(view.locator('.founder-badge, .founder-banner-slot, .founder-banner')).to_have_count(0)
    shot(page, 'my-no-quota-banner')
    page.evaluate("""async () => {
      const rpc = sb.rpc;
      sb.rpc = (name, ...args) => name === 'my_founder_no' ? {data:42} : rpc(name, ...args);
      await loadMyFounder();
    }""")
    expect(view.get_by_text('創始釣友 #42', exact=True)).to_be_visible()
    page.wait_for_function("rpcCalls.includes('get_announcement')")
    assert page.evaluate("!rpcCalls.includes('founder_remaining')")
    shot(page, 'my-founder-badge')


def check_public_sponsor(page):
    page.evaluate("""() => {
      const rpc = sb.rpc;
      window.sponsorFixture = {};
      sb.rpc = (name, ...args) => {
        if (name === 'get_leaderboard_sponsor') return {data:sponsorFixture.sponsor};
        if (name === 'get_leaderboard_contest') return {data:{visible:true,title:'示範比賽'}};
        if (name === 'get_show_sponsor_recruit') {
          if (sponsorFixture.mode === 'network') return Promise.reject(new Error('fixture'));
          if (sponsorFixture.mode === 'missing') return {error:{code:'PGRST202'},data:false};
          if (sponsorFixture.mode === 'no-data') return {};
          return {data:sponsorFixture.mode};
        }
        return rpc(name, ...args);
      };
    }""")
    page.locator('#bottom-nav [data-view="community"]').click()
    page.locator('#view-community').get_by_role('button', name='排行榜', exact=True).click()
    view = P2['active_view'](page, 'leaderboard')
    page.wait_for_function('!leaderboardPromoRequest')
    promo = view.locator('#leaderboard-promo')
    recruit = promo.get_by_role('heading', name='招募贊助商')
    for mode in [True, False, 'network', 'missing', 'no-data', 'false']:
        page.evaluate("""async mode => {
          sponsorFixture = {mode, sponsor:null};
          await loadLeaderboardPromo();
        }""", mode)
        expect(promo.get_by_role('heading', name=re.compile('示範比賽'))).to_be_visible()
        if mode is False:
            expect(recruit).to_have_count(0)
            shot(page, 'recruit-off')
        else:
            expect(recruit).to_be_visible()
            if mode is True:
                shot(page, 'recruit-on')
    for mode in [True, False]:
        page.evaluate("""async mode => {
          sponsorFixture = {mode, sponsor:{shop_name:'示範釣具店'}};
          await loadLeaderboardPromo();
        }""", mode)
        expect(promo.get_by_text('示範釣具店', exact=True)).to_be_visible()
        expect(recruit).to_have_count(0)


def check_admin(browser, origin):
    if not (ROOT / 'admin.html').is_file():
        return
    page = browser.new_page(service_workers='block')
    sdk = """
    window.fixtureRecruitWrites = [];
    window.supabase = {createClient: () => ({
      auth:{getSession:async () => ({data:{session:{user:{id:'admin-fixture'}}}})},
      rpc:async (name,args) => {
        if (name === 'is_admin') return {data:true};
        if (name === 'admin_badges') return {data:{}};
        if (name === 'get_show_sponsor_recruit') {
          if (location.search === '?off') return {data:false};
          if (location.search === '?invalid') return {data:'false'};
          return {error:{code:'PGRST202'}};
        }
        if (name === 'admin_set_show_sponsor_recruit') fixtureRecruitWrites.push(args);
        return {data:null};
      }
    })};
    """

    def route_request(route):
        if route.request.url.startswith(origin + '/'):
            return route.continue_()
        if urlsplit(route.request.url).hostname == 'cdn.jsdelivr.net' and '@supabase/supabase-js' in route.request.url:
            return route.fulfill(body=sdk, content_type='application/javascript')
        return route.abort()

    page.route('**/*', route_request)
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    checkbox = page.get_by_role('checkbox', name='冇贊助時顯示招募贊助商')
    for mode in ['off', 'invalid', 'missing']:
        page.goto(origin + '/admin.html?' + mode + '#lbpromo')
        expect(checkbox).to_be_visible()
        if mode == 'off':
            expect(checkbox).not_to_be_checked()
        else:
            expect(checkbox).to_be_checked()
    for show in [False, True]:
        checkbox.set_checked(show)
        page.get_by_role('button', name='儲存招募設定').click()
        expect(page.locator('#toast')).to_have_text('已儲存招募贊助商設定')
    assert page.evaluate('fixtureRecruitWrites') == [{'p_show': False}, {'p_show': True}]
    assert page.evaluate('[AUDIT_ACT.sponsor_recruit_on, AUDIT_ACT.sponsor_recruit_off]') == [
        ['顯示招募贊助商', 'ok'], ['隱藏招募贊助商', '']]
    assert not errors, errors
    page.context.close()


if __name__ == '__main__':
    check_asset_source()
    handler = partial(P2['QuietHandler'], directory=ROOT)
    with ThreadingHTTPServer(('127.0.0.1', 0), handler) as server, sync_playwright() as playwright:
        Thread(target=server.serve_forever, daemon=True).start()
        origin = f'http://127.0.0.1:{server.server_port}'
        with playwright.chromium.launch() as browser:
            active_action(browser, origin, stale=True)
            print('PASS old trips.js: reloads once, shows refresh notice, active trip opens without errors')
            active_action(browser, origin, stale='version')
            active_action(browser, origin)
            check_worker(browser, origin)
            check_guest(browser, origin)
            print('PASS versioned assets, single SW takeover reload, signed-in active trip and guest quick action')
            page, check, _ = make_page(browser, origin)
            check_start(page)
            print('PASS signed-in picker and invalid_trip_start toast')
            check_founder(page)
            check_public_sponsor(page)
            assert_offline(check)
            page.context.close()
            check_admin(browser, origin)
            print('PASS founder badge, split prompt, sponsor defaults and active sponsor')
