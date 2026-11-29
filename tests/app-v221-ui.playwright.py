"""Offline v221 acceptance. APPV218_ROOT selects an iOS bundle; APPV221_SHOTS saves fixture screenshots."""
from datetime import datetime, timedelta
from functools import partial
from http.server import ThreadingHTTPServer
import os
from pathlib import Path
import re
import runpy
from threading import Thread

from playwright.sync_api import expect, sync_playwright
from ui_glass import measure_glass_contrast, viewport_blurs

V218 = runpy.run_path(str(Path(__file__).with_name('app-v218-post-trip.playwright.py')))
P2 = V218['P2']
ROOT = V218['APP_ROOT']
ACTIVE = V218['ACTIVE_VIEW']
SHOTS = os.getenv('APPV221_SHOTS')
FIXTURE_DAY = datetime.fromisoformat('2026-11-28T10:00:00+08:00')


def capture(page, name, focus=None):
    if not SHOTS:
        return
    if focus is not None:
        focus.evaluate("el => el.scrollIntoView({block:'center', behavior:'instant'})")
    size = page.viewport_size
    directory = Path(SHOTS) / f'{size["width"]}x{size["height"]}'
    directory.mkdir(parents=True, exist_ok=True)
    page.screenshot(path=directory / f'{name}.png', scale='css')


def set_time(page, at):
    page.clock.set_fixed_time(at)
    page.evaluate("document.dispatchEvent(new Event('visibilitychange'))")


def wait_idle(explorer):
    expect(explorer).to_have_attribute('data-motion', 'idle')


def check_contrast(page, selector, *, whole_view=False):
    ratio, *detail = measure_glass_contrast(page, selector, whole_view=whole_view)
    assert ratio >= 4.5, (selector, ratio, detail)
    return ratio


def tide_disclosures(page):
    set_time(page, FIXTURE_DAY)
    page.evaluate("""async () => {
      await tidesLib.ready;
      tidesLib.setNowForTest(new Date(2026, 10, 28, 16).getTime());
      switchWeatherTab('tide');
    }""")
    cards = ACTIVE(page, 'weather').locator('.tide-card')
    primary = cards.first
    expect(cards).to_have_count(12)
    expect(primary).to_have_attribute('data-station', 'QUB')
    expect(primary).to_have_attribute('data-open', 'true')
    expect(primary.locator('.tide-card-toggle')).to_have_count(0)
    hours = primary.locator('.tide-explorer')
    expect(hours).to_have_attribute('data-source', 'hourly')
    forecast = primary.locator('.tide-forecast-toggle')
    expect(forecast).to_contain_text('未來 5 天潮汐')
    expect(forecast).to_contain_text('明日 中潮 1.07m')
    expect(forecast).to_contain_text('▼')
    expect(forecast).to_have_attribute('aria-expanded', 'false')
    expect(primary.locator('.tide-forecast-row')).to_have_count(5)
    expect(primary.locator('.tide-forecast-note')).to_be_hidden()
    summaries = cards.locator('.tide-card-summary')
    expect(summaries).to_have_count(11)
    for summary in summaries.all():
        expect(summary).to_contain_text(re.compile(r'[大中小]潮 \d+\.\d\dm'))
        expect(summary).to_contain_text(re.compile(r'[▲▼] \d\d:\d\d -?\d+\.\d\dm（(?:\d+ (?:小時|分鐘)後|即將)）'))
        expect(summary).to_contain_text(re.compile('[↗↘]'))
    assert page.evaluate("""() => {
      const cards = [...document.querySelectorAll('.tide-card')];
      return document.documentElement.scrollWidth === innerWidth &&
        cards.every(card => !/NaN|undefined/.test(card.textContent) &&
          (!card.querySelector('.tide-card-summary') || card.querySelector('.tide-card-summary').scrollWidth <= card.clientWidth));
    }""")
    capture(page, '01-tide-primary-day')
    capture(page, '02-forecast-and-stations-day', forecast)
    selectors = '.tide-forecast-toggle-title, .tide-forecast-preview, .tide-card-toggle'
    day = check_contrast(page, selectors, whole_view=True)
    set_time(page, FIXTURE_DAY + timedelta(hours=10))
    capture(page, '03-forecast-and-stations-night', forecast)
    night = check_contrast(page, selectors, whole_view=True)
    assert all('tide-card' not in label for label in viewport_blurs(page))
    set_time(page, FIXTURE_DAY)

    forecast.click()
    expect(forecast).to_have_attribute('aria-expanded', 'true')
    expect(primary.locator('.tide-forecast-note')).to_be_visible()
    expect(primary.locator('.tide-forecast-note')).to_contain_text('潮差 = 當日最高與最低潮之差')
    capture(page, '04-forecast-open', forecast)
    forecast.click()
    expect(primary.locator('.tide-forecast-note')).to_be_hidden()

    tpk, cch = cards.nth(1), cards.nth(2)
    chart = tpk.locator('.tide-chart')
    before = chart.evaluate("""el => [el.scrollLeft, el.clientWidth, el.querySelector('svg').getBoundingClientRect().width]""")
    assert before[0] > 0 and abs(before[2] - (before[1] * 3 - 72)) <= 1, before
    expect(tpk.locator('.tide-card-action')).to_be_hidden()
    for station, name in ((tpk, '05-station-tpk'), (cch, '06-station-cch')):
        station.locator('.tide-card-toggle').click()
        expect(station.locator('.tide-card-toggle')).to_have_attribute('aria-expanded', 'true')
        expect(cards.locator('xpath=self::*[@data-primary="false"][@data-open="true"]')).to_have_count(1)
        page.wait_for_function("""code => {
          const card = document.querySelector('.tide-card[data-station="'+code+'"]');
          const distance = card.getBoundingClientRect().top - document.querySelector('#header').getBoundingClientRect().bottom;
          return distance >= -1 && distance <= 10;
        }""", arg=station.get_attribute('data-station'))
        expect(station.locator('.tide-card-action')).to_be_visible()
        expect(station.locator('.tide-hours button')).to_have_count(72)
        expect(station.locator('.tide-forecast-toggle')).to_have_attribute('aria-expanded', 'false')
        expect(station.locator('.tide-card-advice')).to_be_visible()
        capture(page, name)
        if station is tpk:
            assert chart.evaluate('el=>el.scrollLeft') == before[0]
    expect(tpk.locator('.tide-card-toggle')).to_have_attribute('aria-expanded', 'false')
    cch.locator('.tide-forecast-toggle').click()
    for redraw in ("renderMapTideList(document.getElementById('weather-panel'))",
                   "window.dispatchEvent(new Event('tide-hourly-ready'))"):
        page.evaluate(redraw)
        expect(cch.locator('.tide-card-toggle')).to_have_attribute('aria-expanded', 'true')
        expect(cch.locator('.tide-forecast-toggle')).to_have_attribute('aria-expanded', 'true')
    cch.locator('.tide-card-toggle').click()
    expect(cch.locator('.tide-card-toggle')).to_have_attribute('aria-expanded', 'false')
    expect(cch.locator('.tide-card-action')).to_be_hidden()

    page.evaluate("openThreeDayTide('TPK')")
    expect(tpk.locator('.tide-card-toggle')).to_have_attribute('aria-expanded', 'true')
    assert tpk.bounding_box()['y'] >= page.locator('#header').evaluate('el=>el.getBoundingClientRect().bottom') - 1
    assert chart.evaluate('el=>el.scrollLeft') == before[0]
    if page.viewport_size['width'] == 360:
        page.evaluate("openThreeDayTide('QUB')")
        capture(page, '07-narrow-collapsed-stations', forecast)
    return day, night


MOTION_GEOMETRY = """root => {
  const strip = root.querySelector('.tide-hours'), chart = root.querySelector('.tide-chart');
  const line = root.querySelector('.tide-read-line'), output = root.querySelector('.tide-explorer-readout');
  const pill = getComputedStyle(strip, '::before'), transform = new DOMMatrix(pill.transform);
  const tile = strip.querySelector('[aria-pressed=true]');
  const tileRect = tile.getBoundingClientRect(), stripRect = strip.getBoundingClientRect();
  const chartRect = chart.getBoundingClientRect();
  return {
    strip: strip.scrollLeft, chart: chart.scrollLeft,
    line: line.getBoundingClientRect().left + line.offsetWidth / 2,
    lineLeft: parseFloat(line.style.left),
    chartCenter: chartRect.left + chart.clientWidth / 2,
    stripCenter: stripRect.left + strip.clientWidth / 2,
    pill: stripRect.left - strip.scrollLeft + transform.e,
    pillWidth: parseFloat(pill.width) * transform.a,
    tile: tileRect.left, tileWidth: tileRect.width,
    scale: new DOMMatrix(getComputedStyle(tile).transform).a,
    opacity: Number(getComputedStyle(output).opacity),
    height: Number(output.querySelector('.tide-readout-h').textContent),
    text: output.textContent, live: output.getAttribute('aria-live'),
    motion: root.dataset.motion
  };
}"""


def check_motion(page):
    page.evaluate("""() => {
      tidesLib.setNowForTest(new Date(2026, 10, 25, 8, 24).getTime());
      openThreeDayTide('QUB');
    }""")
    explorer = page.locator('.tide-card[data-station="QUB"] .tide-explorer')
    chart, strip = explorer.locator('.tide-chart'), explorer.locator('.tide-hours')
    strip.evaluate("el => el.scrollIntoView({block:'center', behavior:'instant'})")
    samples = explorer.evaluate("""async (root, geometry) => {
      const read = eval(geometry), chart = root.querySelector('.tide-chart');
      chart.scrollLeft -= 36;
      const start = read(root), frames = [], begin = performance.now();
      const tile = root.querySelectorAll('.tide-hours button')[40];
      tile.click();
      const logical = root.dataset.selected === tile.dataset.ms && tile.getAttribute('aria-pressed') === 'true';
      const immediate = read(root);
      await new Promise(resolve => requestAnimationFrame(function record(time) {
        const sample = read(root);
        frames.push({...sample, time:time-begin});
        if (sample.motion === 'idle') resolve();
        else requestAnimationFrame(record);
      }));
      return {start, frames, logical, immediate};
    }""", MOTION_GEOMETRY)
    start, frames, immediate = samples['start'], samples['frames'], samples['immediate']
    end = frames[-1]
    assert samples['logical'] and immediate['lineLeft'] == end['lineLeft'] and immediate['live'] == 'off'
    assert 300 <= end['time'] <= 450, end['time']
    maximum_overshoot = 0
    for name in ('strip', 'chart', 'line', 'pill'):
        values = [f[name] for f in frames]
        lo, hi = sorted([start[name], end[name]])
        maximum_overshoot = max(maximum_overshoot, lo - min(values), max(values) - hi)
        assert len(set(values[:-1])) >= 4, (name, values)
        sign = 1 if end[name] > start[name] else -1
        assert all((b - a) * sign >= -1 for a, b in zip(values, values[1:])), (name, values)
    for f in frames:
        progress = [(f[key] - start[key]) / (end[key] - start[key]) for key in ('strip', 'chart', 'line')]
        assert max(progress) - min(progress) <= .05, (progress, f)
    assert maximum_overshoot <= 1, maximum_overshoot
    assert abs(end['tile'] + end['tileWidth']/2 - end['stripCenter']) <= 1
    assert abs(end['line'] - end['chartCenter']) <= 1.1
    assert abs(end['pill'] - end['tile']) <= 1 and abs(end['pillWidth'] - end['tileWidth']) <= 1
    assert abs(end['scale'] - 1.04) < .001
    assert any(f['opacity'] < 1 for f in frames[:-1]) and end['opacity'] == 1
    assert any(min(start['height'], end['height']) < f['height'] < max(start['height'], end['height']) for f in frames[:-1])
    assert end['live'] == 'polite' and re.fullmatch(r'\d+/\d+ \d\d:\d\d · \d+\.\d\d 米 · (漲中|退中)', end['text'])
    capture(page, '08-motion-final')
    active_tile = '.tide-card[data-station="QUB"] .tide-hours button[aria-pressed="true"]'
    day = check_contrast(page, active_tile)
    set_time(page, FIXTURE_DAY + timedelta(hours=10))
    night = check_contrast(page, active_tile)
    set_time(page, FIXTURE_DAY)

    # Sample the same easing driver at fixed timestamps for reproducible screenshots.
    if SHOTS:
        explorer.evaluate("""root => {
          root.querySelector('[data-now]').click();
        }""")
        wait_idle(explorer)
        explorer.evaluate("""root => {
          const original = window.requestAnimationFrame;
          const cancel = window.cancelAnimationFrame;
          window.requestAnimationFrame = callback => {
            if (!window.fixtureMotionFrame) window.fixtureMotionStart = performance.now();
            window.fixtureMotionFrame = callback;
            return 1;
          };
          window.cancelAnimationFrame = () => {};
          window.finishFixtureMotion = () => { window.requestAnimationFrame = original; window.cancelAnimationFrame = cancel; };
          root.querySelectorAll('.tide-hours button')[40].click();
        }""")
        for at in (100, 200, 350):
            page.evaluate('at => fixtureMotionFrame(fixtureMotionStart + at)', at)
            capture(page, f'09-motion-{at}ms')
        page.evaluate('finishFixtureMotion()')
        wait_idle(explorer)

    retarget = explorer.evaluate("""async (root, geometry) => {
      const read = eval(geometry), tiles = root.querySelectorAll('.tide-hours button');
      tiles[16].click();
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const before = read(root);
      tiles[31].dispatchEvent(new PointerEvent('pointerdown', {bubbles:true}));
      tiles[31].click();
      const after = read(root);
      return [before.pill, after.pill, before.line, after.line];
    }""", MOTION_GEOMETRY)
    assert abs(retarget[0] - retarget[1]) <= 1 and abs(retarget[2] - retarget[3]) <= 1, retarget
    wait_idle(explorer)
    expect(strip.locator('[aria-pressed=true]')).to_have_count(1)
    expect(strip.locator('button').nth(31)).to_have_attribute('aria-pressed', 'true')
    expect(chart.locator('.tide-read-line')).to_have_css('transform', 'none')
    expect(chart.locator('.tide-read-line')).to_have_css('will-change', 'auto')
    expect(explorer.locator('.tide-explorer-readout')).to_have_css('will-change', 'auto')

    held = strip.evaluate("""strip => {
      strip.children[46].click();
      strip.dispatchEvent(new Event('touchstart', { bubbles: true }));
      return strip.scrollLeft;
    }""")
    wait_idle(explorer)
    page.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
    assert strip.evaluate('el=>el.scrollLeft') == held
    strip.evaluate('el=>el.scrollLeft+=170')
    page.wait_for_function("""() => {
      const el = document.querySelector('.tide-card[data-station="QUB"] .tide-hours');
      return el.querySelector('[aria-pressed=true]') !== el.children[46];
    }""")
    wait_idle(explorer)

    for selector in ('[data-day="0"]', '[data-day="1"]', '[data-day="2"]', '[data-now]'):
        assert explorer.locator(selector).evaluate("el => { el.click(); return el.closest('.tide-explorer').dataset.motion; }") == 'animating'
        wait_idle(explorer)
    chart.focus()
    for key in ('ArrowRight', 'ArrowLeft', 'ArrowRight', 'Home'):
        assert chart.evaluate("""(el, key) => {
          el.dispatchEvent(new KeyboardEvent('keydown', {key, bubbles:true}));
          return el.closest('.tide-explorer').dataset.motion;
        }""", key) == 'animating'
        wait_idle(explorer)
        assert explorer.evaluate(MOTION_GEOMETRY)['live'] == 'polite'

    page.emulate_media(reduced_motion='reduce')
    reduced = explorer.evaluate("""(root, geometry) => {
      root.querySelectorAll('.tide-hours button')[40].click();
      return eval(geometry)(root);
    }""", MOTION_GEOMETRY)
    assert reduced['motion'] == 'idle' and reduced['scale'] == 1 and reduced['opacity'] == 1
    assert abs(reduced['strip'] - end['strip']) <= 1 and abs(reduced['chart'] - end['chart']) <= 1
    assert abs(reduced['pill'] - reduced['tile']) <= 1, reduced
    assert reduced['text'] == end['text']
    expect(chart.locator('.tide-read-line')).to_have_css('transform', 'none')
    capture(page, '10-reduced-motion-final')
    for control in ('[data-day="0"]', '[data-day="1"]', '[data-day="2"]', '[data-now]', '[data-step="30"]'):
        assert explorer.locator(control).evaluate("el => { el.click(); return el.closest('.tide-explorer').dataset.motion; }") == 'idle'
    expect(strip.locator('button')).to_have_count(144)
    return end['time'], maximum_overshoot, min(day, night)


def stats(page):
    set_time(page, FIXTURE_DAY)
    page.evaluate("state.mySubTab='stats'; switchView('my')")
    section = ACTIVE(page, 'my').locator('.ms-card').filter(has=page.get_by_role('heading', name='每月魚獲'))
    for name, counts in (('three', [2, 1, 3]), ('one', [0, 0, 3]), ('empty', [0, 0, 0])):
        page.evaluate("""counts => {
          state.catches = counts.flatMap((count, month) => Array.from({length:count}, (_, i) => ({
            id:'month-'+month+'-'+i, isMine:true, userId:state.user.id, species:'泥鯭', spot:'示範釣點',
            date:'2026-'+String(9+month).padStart(2,'0')+'-03', time:'08:00'
          })));
          state.trips = [];
          renderMyView();
        }""", counts)
        expect(section.locator('.ms-col em')).to_have_text(['9月', '10月', '11月'])
        expect(section.locator('.ms-col i')).to_have_text(list(map(str, counts)))
        expect(section.locator('.ms-sub')).to_have_text(
            '最近 3 個月' if any(counts) else '最近 3 個月未有魚獲記錄')
        expect(section.locator('.ms-cols')).to_have_attribute('aria-label',
            '，'.join(f'{9+i}月：{n} 條' for i, n in enumerate(counts)))
        bars = section.locator('.c').evaluate_all("""els => els.map(el => {
          const r = el.getBoundingClientRect(); return [r.width, r.left + r.width/2, r.height];
        })""")
        assert all(w == bars[0][0] <= 40 and (h == 4) == (n == 0) for (w, _, h), n in zip(bars, counts))
        assert abs(2*bars[1][1] - bars[0][1] - bars[2][1]) <= 1
        capture(page, f'11-monthly-{name}', section)


def trip_returns_and_urgency(page):
    page.emulate_media(reduced_motion='reduce')
    set_time(page, FIXTURE_DAY)
    page.evaluate(V218['STORE'])
    page.evaluate("""async () => {
      const trip = {id:'fixture-return', user_id:state.user.id, spot:'示範釣點',
        started_at:new Date(Date.now()-3600000).toISOString(), ended_at:null};
      fixtureRows.fishing_trips.push(trip);
      fixtureRows.catches.push({id:'fixture-catch', trip_id:trip.id, user_id:state.user.id,
        created_at:new Date(Date.now()-60000).toISOString(), catch_date:'2026-11-28', fish_type:'泥鯭'});
      state.trips = await dbLoadTrips();
      state.catches = await dbLoadCatches();
      state.activeTrip = state.trips[0];
      switchView('record');
      renderActiveTripBanner();
    }""")
    page.locator('.atb-actions').get_by_role('button', name='結束', exact=True).click()
    view = ACTIVE(page, 'trips')
    expect(view.locator('.trip-ended-title')).to_have_text('行程已結束')
    assert page.evaluate("!history.state?.hkfSubview && !state.tripDetailFromMy")
    capture(page, '12-trip-ended')
    set_time(page, FIXTURE_DAY + timedelta(minutes=1))
    view.get_by_role('button', name='← 返回行程列表').click()
    assert page.evaluate("state.mySubTab === 'trips' && state.tripDetailId === null && state.justEndedTripId === null")
    history = ACTIVE(page, 'my')
    expect(history.locator('.my-sub-tab.active')).to_have_text('我的行程')
    expect(history.get_by_text(re.compile('已結束行程'))).to_be_visible()
    expect(history.locator('.start-trip-btn, .trip-start-card')).to_have_count(0)
    card = history.locator('.my-trip-history .trip-card').filter(has_text='示範釣點')
    countdown = card.locator('.supplement-time')
    expect(countdown).to_have_text('補資料剩 4 小時 59 分')
    expect(countdown).to_have_attribute('data-urgency', 'open')
    expect(countdown).to_have_css('color', 'rgb(255, 213, 74)')
    capture(page, '13-trip-list-return-yellow')
    contrast = [check_contrast(page, '.trip-card .supplement-time')]
    card.click()
    row = view.locator('button.trip-catch-mini')
    expect(row.locator('.supplement-missing')).to_have_text('欠重量・欠磅相')
    expect(row.locator('.supplement-time')).not_to_have_css('color', 'rgb(255, 213, 74)')
    row.click()
    sheet = page.get_by_role('dialog', name='補資料')
    expect(sheet).to_be_visible()
    expect(sheet.locator('#catch-supplement-countdown')).to_have_css('color', 'rgb(203, 228, 237)')
    page.keyboard.press('Escape')
    expect(sheet).to_be_hidden()
    view.get_by_role('button', name='← 返回行程列表').click()

    countdown.evaluate("el => window.fixtureCountdown = el")
    set_time(page, FIXTURE_DAY + timedelta(hours=4, minutes=1))
    page.evaluate('refreshSupplementCountdowns()')
    assert countdown.evaluate('el => el === window.fixtureCountdown')
    expect(countdown).to_have_text('補資料剩 59 分')
    expect(countdown).to_have_attribute('data-urgency', 'soon')
    expect(countdown).to_have_css('color', 'rgb(255, 159, 67)')
    capture(page, '14-trip-list-orange-day')
    contrast.append(check_contrast(page, '.trip-card .supplement-time'))

    # A second fixture countdown on the same card exercises both colors over the night backdrop.
    set_time(page, FIXTURE_DAY + timedelta(hours=10))
    for hours, name in ((5, 'yellow'), (0.99, 'orange')):
        countdown.evaluate('(el, hours) => el.dataset.supplementDeadline = Date.now() + hours*3600000', hours)
        page.evaluate('refreshSupplementCountdowns()')
        contrast.append(check_contrast(page, '.trip-card .supplement-time'))
        capture(page, '15-trip-list-night-' + name)
    countdown.evaluate('el => el.dataset.supplementDeadline = Date.now() - 1')
    page.evaluate('refreshSupplementCountdowns()')
    expect(countdown).to_have_text('已截止')
    expect(countdown).to_have_attribute('data-urgency', 'closed')
    assert countdown.evaluate("el=>getComputedStyle(el).color") == card.locator('.trip-card-time').first.evaluate("el=>getComputedStyle(el).color")
    expect(ACTIVE(page, 'my').locator('.my-sub-tab.active')).to_have_text('我的行程')
    page.evaluate('goToTripsHome()')
    expect(view.get_by_text('準備好去釣魚？')).to_be_visible()
    view.get_by_role('button', name='開始行程').click()
    view.get_by_role('button', name='取消').click()
    expect(view.get_by_text('準備好去釣魚？')).to_be_visible()
    return contrast


if __name__ == '__main__':
    with ThreadingHTTPServer(('127.0.0.1', 0), partial(P2['QuietHandler'], directory=ROOT)) as server, sync_playwright() as p:
        Thread(target=server.serve_forever, daemon=True).start()
        origin = f'http://127.0.0.1:{server.server_port}'
        browser = p.chromium.launch()
        for size in ((360, 740), (390, 844)):
            page, check = P2['make_page'](browser, origin, size, configure=V218['configure_ios'])
            ACTIVE(page, 'home')
            tide_contrast = tide_disclosures(page)
            if size[0] == 390:
                duration, overshoot, pill_contrast = check_motion(page)
                print(f'PASS tide motion {duration:.1f}ms, maximum overshoot {overshoot:.2f}px, pill contrast {pill_contrast:.2f}:1')
            stats(page)
            trip_contrast = trip_returns_and_urgency(page)
            assert not check['errors'] and not check['supabase'], check
            print(f'PASS {size[0]}×{size[1]} disclosures, monthly bars and trip flow; '
                  f'tide contrast {min(tide_contrast):.2f}:1, countdown contrast {min(trip_contrast):.2f}:1')
            page.close()
        browser.close()
