"""全港排行榜宣傳離線驗收。設 SHOT_DIR 可輸出 390×844 截圖。"""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import os
from pathlib import Path
from threading import Thread

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[1]
PRIZE = 'https://images.example.org/prize.webp'
MISSING_PRIZE = 'https://images.example.org/missing.webp'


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
    page = browser.new_page(viewport={'width': 390, 'height': 844}, is_mobile=True, has_touch=True,
                            timezone_id='America/New_York', locale='zh-HK', service_workers='block')
    def offline(route):
        if route.request.url.startswith(origin + '/'):
            return route.continue_()
        if route.request.url == PRIZE:
            return route.fulfill(path=ROOT / 'photos/黑鱲.webp', content_type='image/webp')
        if route.request.url == MISSING_PRIZE:
            return route.fulfill(status=404, body='')
        return route.abort()

    page.route('**/*', offline)
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.add_init_script("localStorage.setItem('hk-fishing-analytics-consent','no'); localStorage.setItem('sw-cleared-v106','1');")
    page.goto(origin + '/index.html')
    page.evaluate("""() => {
      const originalSet = window.setInterval;
      const originalClear = window.clearInterval;
      window.contestTimers = new Set();
      window.setInterval = (fn, delay, ...args) => {
        const id = originalSet(fn, delay, ...args);
        if (fn.name === 'tick' && delay === 1000) contestTimers.add(id);
        return id;
      };
      window.clearInterval = id => { contestTimers.delete(id); originalClear(id); };
      state.user = {id:'v221-fixture'};
      state.catches = [];
      window.promoResults = {};
      sb = {rpc: async name => {
        if (name.startsWith('get_leaderboard_')) {
          await new Promise(resolve => setTimeout(resolve, 50));
          const result = promoResults[name];
          if (result === 'network') throw new Error('network');
          return result;
        }
        return {data: []};
      }};
      fetchLbRows = async (type, period) => {
        state.lbCache[type + '|' + period] = {at: Date.now(), rows: []};
      };
      dbLoadTrips = async () => [];
      showApp();
      switchView('my');
    }""")
    page.evaluate("""() => {
      promoResults.get_leaderboard_sponsor = {data:{
        shop_name:'維港釣具', address:'香港仔海旁道 18 號', prize:'釣具禮券', link_url:'https://example.org/shop'
      }};
      promoResults.get_leaderboard_contest = {data:{
        title:'釣港首次釣魚比賽即將開始', subtitle:'全港釣友一齊參加',
        starts_at:new Date(Date.now() + 90061000).toISOString(), visible:true
      }};
      switchView('leaderboard');
    }""")
    cards = page.locator('#leaderboard-promo')
    contest = cards.locator('.lb-contest')
    sponsor = cards.locator('.lb-sponsor')
    countdown = contest.locator('#lb-contest-countdown')
    expect(page.locator('.lb-list')).to_be_visible()
    expect(contest).to_contain_text('香港時間')
    expect(contest).to_contain_text('全港釣友一齊參加')
    expect(countdown).to_contain_text('仲有 1 日 1 小時 1 分鐘')
    expect(sponsor).to_contain_text('香港仔海旁道 18 號')
    expect(sponsor).to_contain_text('釣具禮券')
    shop = sponsor.get_by_role('link', name='維港釣具')
    expect(shop).to_have_attribute('href', 'https://example.org/shop')
    expect(shop).to_have_attribute('rel', 'noopener noreferrer')
    assert cards.evaluate("el => [...el.children].map(x => x.classList[1]).join() === 'lb-contest,lb-sponsor' && el.nextElementSibling.matches('.lb-tabs')")
    screenshot(page, 'contest-countdown')

    page.evaluate("setLbType('quantity'); setLbPeriod('month')")
    assert page.evaluate('contestTimers.size === 1')
    page.evaluate("switchView('my')")
    assert page.evaluate('contestTimers.size === 0')
    page.evaluate("switchView('leaderboard')")
    expect(countdown).to_contain_text('仲有')
    page.wait_for_function('!leaderboardPromoRequest')
    assert page.evaluate('contestTimers.size === 1')
    page.evaluate("""() => {
      promoResults.get_leaderboard_contest.data.starts_at = new Date(Date.now() - 1000).toISOString();
      loadLeaderboardPromo();
    }""")
    expect(countdown).to_have_text('已經開始')
    assert page.evaluate('contestTimers.size === 0')

    page.evaluate("""() => {
      promoResults.get_leaderboard_sponsor = {data:null};
      promoResults.get_leaderboard_contest.data.starts_at = null;
      loadLeaderboardPromo();
    }""")
    expect(countdown).to_have_text('即將開始，敬請期待')
    screenshot(page, 'contest-no-date')
    contact = sponsor.get_by_role('link', name='私訊釣港 FB 專頁')
    expect(contact).to_have_attribute('href', 'https://m.me/61595029872121')
    expect(contact).to_have_attribute('target', '_blank')
    expect(contact).to_have_attribute('rel', 'noopener noreferrer')
    expect(page.locator('body')).not_to_contain_text('51789279')
    page.evaluate("promoResults.get_leaderboard_contest.data.visible = false; loadLeaderboardPromo()")
    expect(contest).to_have_count(0)
    page.evaluate("""() => {
      promoResults.get_leaderboard_sponsor = {data:{shop_name:'維港釣具', address:'香港仔海旁道 18 號',
        prize:'釣具禮券', link_url:'https://example.org/shop'}};
      loadLeaderboardPromo();
    }""")
    expect(sponsor.get_by_role('link')).to_have_attribute('href', 'https://example.org/shop')
    screenshot(page, 'sponsor')
    photo = sponsor.locator('.lb-sponsor-image')
    expect(photo).to_have_count(0)
    expect(sponsor).to_contain_text('地址：香港仔海旁道 18 號')
    page.evaluate("""url => {
      promoResults.get_leaderboard_sponsor.data.prize_image_url = url;
      promoResults.get_leaderboard_sponsor.data.address = '地址：香港仔海旁道 18 號';
      loadLeaderboardPromo();
    }""", PRIZE)
    expect(photo).to_be_visible()
    page.wait_for_function("document.querySelector('.lb-sponsor-image')?.naturalWidth > 0")
    assert photo.bounding_box()['x'] > sponsor.locator('.lb-sponsor-copy').bounding_box()['x']
    assert photo.bounding_box()['width'] == 104
    assert sponsor.evaluate('el => el.scrollWidth === el.clientWidth')
    assert sponsor.inner_text().count('地址：') == 1
    screenshot(page, 'sponsor-image')
    photo.click()
    expect(page.locator('#photo-zoom img')).to_have_attribute('src', PRIZE)
    page.keyboard.press('Escape')
    expect(page.locator('#photo-zoom')).to_be_hidden()

    with page.expect_response(MISSING_PRIZE) as missing:
        page.evaluate("""url => {
          promoResults.get_leaderboard_sponsor.data.prize_image_url = url;
          promoResults.get_leaderboard_sponsor.data.address = '地址:香港仔海旁道 18 號';
          loadLeaderboardPromo();
        }""", MISSING_PRIZE)
    assert missing.value.status == 404
    expect(photo).to_have_count(0)
    expect(sponsor).to_contain_text('地址:香港仔海旁道 18 號')
    assert '地址：' not in sponsor.inner_text()
    assert sponsor.locator('.lb-sponsor-copy').evaluate('el => el.getBoundingClientRect().width >= el.parentElement.clientWidth - 28')
    page.evaluate("""() => {
      promoResults.get_leaderboard_sponsor.data.prize_image_url = 'http://images.example.org/prize.webp';
      loadLeaderboardPromo();
    }""")
    page.wait_for_function('!leaderboardPromoRequest')
    expect(photo).to_have_count(0)
    page.evaluate("""() => {
      promoResults.get_leaderboard_sponsor.data.link_url = 'javascript:alert(1)';
      loadLeaderboardPromo();
    }""")
    expect(sponsor.get_by_role('link')).to_have_count(0)
    expect(sponsor).to_contain_text('維港釣具')
    page.evaluate("promoResults.get_leaderboard_sponsor = {data:null}; loadLeaderboardPromo()")
    expect(sponsor).to_contain_text('招募贊助商')
    screenshot(page, 'recruitment')

    for failed in ('sponsor', 'contest'):
        page.evaluate("""failed => {
          promoResults.get_leaderboard_sponsor = {data:null};
          promoResults.get_leaderboard_contest = {data:{title:'比賽預告'}};
          promoResults['get_leaderboard_' + failed] = failed === 'contest' ? 'network' :
            {error:{message:'Could not find function in schema cache'}};
          loadLeaderboardPromo();
        }""", failed)
        page.wait_for_function('!leaderboardPromoRequest')
        expect(cards.locator('section')).to_have_count(0)
        expect(page.locator('.lb-list')).to_contain_text('暫無排行榜數據')

    assert not errors, errors
    browser.close()
print('PASS 贊助商、招募、比賽倒數、計時器同 RPC 失敗降級')
