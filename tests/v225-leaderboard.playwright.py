"""排行榜離線驗收，設 SHOT_DIR 可輸出 390 同 375 像素闊截圖。"""
from datetime import datetime
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import os
from pathlib import Path
from threading import Thread

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[1]


class Handler(SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass


def screenshot(page, label, width):
    if directory := os.environ.get('SHOT_DIR'):
        target = Path(directory)
        target.mkdir(parents=True, exist_ok=True)
        page.screenshot(path=target / f'v226-{label}-{width}.png', animations='disabled', scale='css')


def exercise(browser, origin, width):
    page = browser.new_page(viewport={'width': width, 'height': 844}, is_mobile=True, has_touch=True,
                            locale='zh-HK', timezone_id='Asia/Hong_Kong', service_workers='block')
    page.route('**/*', lambda route: route.continue_() if route.request.url.startswith(origin + '/') else route.abort())
    page.add_init_script("""
      localStorage.setItem('hk-fishing-analytics-consent', 'no');
      localStorage.setItem('sw-cleared-v106', '1');
    """)
    page.clock.set_fixed_time(datetime.fromisoformat('2026-11-01T00:15:00+08:00'))
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.goto(origin + '/index.html')
    page.evaluate("""() => {
      window.lbCalls = [];
      const november = ['青衣釣友', '長洲釣友', '西貢釣友', '我的測試名次'].map((display_name, i) => ({
        display_name, catch_id: 'nov-' + i, is_mine: i === 3, species: '黑鱲',
        catch_date: '2026-11-01', weight_kg: [2.55, 2.35, 2.034, 1.286][i], like_count: 2
      }));
      state.user = {id:'v225-fixture'};
      state.catches = [];
      sb = {rpc: async (name, args) => {
        lbCalls.push([name, args]);
        const october = args?.p_anchor === '2026-10-01';
        if (name === 'lb_biggest') return {data: october
          ? [{...november[0], display_name:'十月重量冠軍', catch_id:'oct', catch_date:'2026-10-31'}] : november};
        if (name === 'lb_stats') return {data: october && args.p_sort === 'quantity'
          ? [{entry_id:'oct-quantity', display_name:'十月數量冠軍', catch_count:12, spot_count:2, species_count:3}] : []};
        if (name === 'lb_my_rank') return {data: args.p_board === 'biggest' && !october
          ? {rank:4, total:4, value:1.286, gap:0.748, pending:true} : {rank:null, pending:false}};
        if (name === 'lb_founder_nos') return {data:{'nov-0':1}};
        if (name === 'get_leaderboard_sponsor') return {data:{shop_name:'十一月贊助', prize:'十一月獎品'}};
        return {data:null};
      }};
      dbLoadTrips = async () => [];
      showApp();
      switchView('leaderboard');
    }""")
    view = page.locator('#view-leaderboard')
    picker = view.locator('#lb-date-picker')
    podium = view.locator('#lb-podium')
    rows = view.locator('.lb-list .lb-item')
    banner = view.locator('#leaderboard-promo')
    rank = view.locator('#lb-my-rank')
    expect(view.locator('.lb-period.active')).to_have_text('月度')
    expect(view.locator('.lb-period-row')).to_have_count(1)
    expect(view.locator('.lb-period-row button')).to_have_text(['月度', '年度', '總榜'])
    expect(view).not_to_contain_text('季度')
    expect(view.locator('details.lb-rules')).to_have_count(0)
    expect(picker).to_contain_text('2026年11月')
    expect(picker.get_by_role('button', name='下一月')).to_be_disabled()
    expect(banner).to_contain_text('11月比賽 · 仲有 30 日')
    expect(banner).to_contain_text('十一月獎品')
    screenshot(page, 'current-month', width)

    expect(podium.locator('.lb-item')).to_have_count(3)
    expect(rows).to_have_count(1)
    expect(rows.first.locator('.lb-rank')).to_have_text('4')
    expect(podium.locator('[data-rank="1"]')).to_contain_text('今天')
    expect(podium.locator('[data-rank="1"]')).to_contain_text('創始釣友 #1')
    expect(podium.locator('[data-rank="1"]')).to_contain_text('全港重量霸主')
    expect(podium.locator('[data-rank="3"] .lb-value')).to_contain_text('3.4 斤')
    expect(podium.locator('[data-rank="3"] .lb-weight-alt')).to_have_text('2.03 公斤')
    expect(rank).to_contain_text('你而家第 4 名，差第三名 1.3 斤')
    expect(rank.locator('.lb-weight-alt')).to_have_text('0.74 公斤')
    expect(rows.first.locator('.lb-value')).to_contain_text('2.1 斤')
    assert rank.evaluate("el => getComputedStyle(el).backgroundColor !== getComputedStyle(document.getElementById('app')).backgroundColor")
    expect(rank).to_contain_text('另有魚獲審核中')
    screenshot(page, 'rank-gap', width)
    boxes = [podium.locator(f'[data-rank="{n}"]').bounding_box() for n in (2, 1, 3)]
    assert boxes[0]['x'] < boxes[1]['x'] < boxes[2]['x']
    assert boxes[1]['y'] < min(boxes[0]['y'], boxes[2]['y'])
    assert page.evaluate('(width) => document.documentElement.scrollWidth <= width', width)
    rows.first.evaluate("row => row.scrollIntoView({block:'center'})")
    assert rows.first.bounding_box()['y'] + rows.first.bounding_box()['height'] <= page.locator('#bottom-nav').bounding_box()['y']
    screenshot(page, 'podium', width)
    page.evaluate("window.scrollTo(0, 0); document.getElementById('main').scrollTop = 0")

    page.evaluate("setPrefWeightUnit('kg')")
    expect(podium.locator('[data-rank="3"] .lb-value')).to_contain_text('2.03 公斤')
    expect(podium.locator('[data-rank="3"] .lb-weight-alt')).to_have_text('3.4 斤')
    expect(rows.first.locator('.lb-value')).to_contain_text('1.29 公斤')
    expect(rank).to_contain_text('差第三名 0.74 公斤')
    expect(rank.locator('.lb-weight-alt')).to_have_text('1.3 斤')
    page.evaluate("""
      state.lbCache['my|biggest|month|2026-11'].rows.gap = 0.001;
      renderLeaderboardView();
    """)
    expect(rank).to_contain_text('差少少就追到第三名！')
    expect(rank.locator('.lb-weight-alt')).to_have_count(0)
    page.locator('#lb-rules-info').click()
    modal = page.get_by_role('dialog', name='上榜條件')
    expect(modal).to_contain_text('即場影魚相')
    expect(modal).to_contain_text('行程結束後 5 小時內補重量同磅相')
    page.keyboard.press('Escape')
    expect(modal).to_be_hidden()

    picker.get_by_role('button', name='上一月').click()
    expect(picker).to_contain_text('2026年10月')
    expect(picker.get_by_role('button', name='上一月')).to_be_disabled()
    expect(banner).to_have_text('10月比賽已結束')
    expect(banner).not_to_contain_text('十一月獎品')
    champions = view.locator('#lb-past-champs')
    for label in ('十月重量冠軍', '十月數量冠軍', '暫無'):
        expect(champions).to_contain_text(label)
    expect(podium.locator('.lb-item')).to_have_count(1)
    screenshot(page, 'past-month', width)

    view.get_by_role('button', name='年度').click()
    expect(picker).to_contain_text('2026年')
    expect(picker.locator('button:disabled')).to_have_count(2)
    expect(champions).to_have_count(0)
    view.get_by_role('button', name='總榜').click()
    expect(picker).to_have_count(0)
    page.evaluate("setLbPeriod('quarter')")
    expect(picker).to_contain_text('2026年11月')

    view.get_by_role('button', name='品種王者').click()
    expect(podium).to_have_count(0)
    expect(view.locator('.empty-state')).to_contain_text('暫無排行榜數據')
    record = rank.get_by_role('button', name='記錄魚獲去上榜')
    expect(record).to_be_visible()
    screenshot(page, 'empty', width)
    record.click()
    expect(page.locator('#view-record')).to_be_visible()
    expect(page.locator('#lb-rules-info')).to_have_count(0)
    assert page.evaluate("""() => {
      const called = (name, period, anchor, board) => lbCalls.some(([rpc, args]) =>
        rpc === name && args?.p_period === period && args?.p_anchor === anchor && (!board || args.p_sort === board));
      return called('lb_biggest', 'month', '2026-11-01')
        && called('lb_biggest', 'month', '2026-10-01')
        && called('lb_stats', 'month', '2026-10-01', 'quantity')
        && called('lb_stats', 'month', '2026-10-01', 'species')
        && called('lb_my_rank', 'month', '2026-10-01')
        && called('lb_biggest', 'year', '2026-01-01')
        && called('lb_biggest', 'all', undefined);
    }""")
    assert page.evaluate("""() =>
      periodFilter({date:'2026-10-31T16:00:00Z'}, 'month', '2026-11-01')
      && !periodFilter({date:'2026-10-31T15:59:59Z'}, 'month', '2026-11-01')
      && periodFilter({date:'2026-10-31'}, 'month', '2026-10-01')
    """)
    page.evaluate("state.user = null; switchView('leaderboard')")
    expect(view).to_contain_text('登入')
    expect(page.locator('#lb-rules-info')).to_have_count(0)
    assert not errors, errors
    page.close()


with ThreadingHTTPServer(('127.0.0.1', 0), partial(Handler, directory=ROOT)) as server, sync_playwright() as p:
    Thread(target=server.serve_forever, daemon=True).start()
    browser = p.chromium.launch()
    for width in (390, 375):
        exercise(browser, f'http://127.0.0.1:{server.server_port}', width)
    browser.close()
print('PASS 月度及年度界線、頒獎台、過往冠軍、重量偏好、上榜條件同空榜')
