"""Offline v224 acceptance for web, iOS source, and generated iOS bundles."""
from functools import partial
from http.server import ThreadingHTTPServer
import os
from pathlib import Path
import re
import runpy
from threading import Thread

from playwright.sync_api import expect, sync_playwright

from ui_glass import luminance, measure_glass_contrast


V223 = runpy.run_path(str(Path(__file__).with_name('app-v223-ui.playwright.py')))
V222, V218, P2 = V223['V222'], V223['V218'], V223['P2']
ROOT = V218['APP_ROOT']
SHOTS = os.getenv('APPV224_SHOTS')
TAB_LABELS = ['魚獲記錄', '魚種圖鑑', '我的行程', '我的統計']


def scroll_to(target):
    target.evaluate("el => el.scrollIntoView({block:'center', behavior:'instant'})")


def shot(page, name, target=None):
    if not SHOTS:
        return
    if target:
        scroll_to(target)
    expect(page.locator('.view.active.fade-in, #toast.show')).to_have_count(0)
    size = page.viewport_size
    output = Path(SHOTS)
    output.mkdir(parents=True, exist_ok=True)
    page.screenshot(path=output / f'{name}-{size["width"]}x{size["height"]}.png',
                    scale='css', animations='disabled')


def trip_tab(page):
    home = P2['active_view'](page, 'home')
    home.get_by_role('button', name='我的行程', exact=True).click()
    my = P2['active_view'](page, 'my')
    expect(my.locator('.my-account-bar')).to_be_visible()
    expect(my.locator('.my-version')).to_have_text('釣港 v224')
    expect(my.locator('.ui-view-link, .start-trip-btn')).to_have_count(0)
    tabs = my.locator('.my-sub-tab')
    expect(tabs).to_have_text(TAB_LABELS)
    active = my.locator('.my-sub-tab[aria-pressed="true"]')
    expect(active).to_have_text('我的行程')
    history = my.locator('.my-trip-history')
    names = history.locator('.trip-card-title')
    expect(names).to_have_text(['示範已結束行程'])
    for width, height in ((390, 844), (360, 740)):
        page.set_viewport_size({'width': width, 'height': height})
        geometry = tabs.evaluate_all("""els => {
          const group = els[0].parentElement.getBoundingClientRect();
          return els.map(el => {
            const r = el.getBoundingClientRect(), style = getComputedStyle(el);
            return {left:r.left, right:r.right, width:r.width, y:r.top, height:r.height,
              inside:r.left >= group.left && r.right <= group.right + 1,
              nowrap:style.whiteSpace === 'nowrap' && el.scrollWidth <= el.clientWidth};
          });
        }""")
        assert len({x['y'] for x in geometry}) == 1
        assert all(x['inside'] and x['nowrap'] and x['height'] >= 44 for x in geometry), geometry
        assert all(a['right'] <= b['left'] for a, b in zip(geometry, geometry[1:])), geometry
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
        shot(page, 'my-trip-tabs')
        print(f'PASS {width}px single-row trip tabs: {[round(r["width"], 1) for r in geometry]}px × {geometry[0]["height"]}px')
    page.set_viewport_size({'width': 390, 'height': 844})
    my.get_by_role('button', name='魚獲記錄', exact=True).click()
    my.get_by_role('button', name='我的行程', exact=True).click()
    expect(names).to_have_text(['示範已結束行程'])
    history.locator('.trip-card').click()
    details = P2['active_view'](page, 'trips')
    expect(details.locator('.trip-detail-title')).to_have_text('示範已結束行程')
    details.get_by_role('button', name='← 返回行程列表').click()
    expect(active).to_have_text('我的行程')
    expect(history.locator('.trip-card')).to_be_visible()
    page.wait_for_function('!history.state?.hkfSubview')

    history.locator('.trip-card').click()
    expect(details.locator('.trip-detail-title')).to_be_visible()
    page.evaluate('history.back()')
    expect(history.locator('.trip-card')).to_be_visible()
    expect(active).to_have_text('我的行程')

    page.evaluate("""() => {
      state.trips = [{...state.trips[0], endedAt:null}, {...state.trips[0], isDemo:true}];
      renderMyView();
    }""")
    expect(history.get_by_text('還沒有歷史行程')).to_be_visible()
    expect(history.locator('.trip-card')).to_have_count(0)
    print('PASS home and My routes share the trip list, including detail Back, history Back, and the empty state')


def statistics(page):
    V222['now'](page)
    page.evaluate("""() => {
      state.catches = state.catches.filter(c => c.isMine && !c.isDemo)
        .map(c => ({...c, method:'浮游磯釣', bait:'生蝦'}));
      state.mySubTab='stats';
      switchView('my');
    }""")
    stats = P2['active_view'](page, 'my')
    headings = ['收穫最多嘅釣點', '最常釣到嘅魚種', '最多收穫嘅釣法同魚餌']
    for index, title in enumerate(headings):
        card = stats.locator('.ms-card').filter(has=page.get_by_role('heading', name=title, exact=True))
        expect(card.locator('p.ms-sub')).to_have_count(0)
        expect(card.locator('.ms-row, .ms-chip').first).to_be_visible()
        shot(page, f'stats-{index + 1}', card)
    expect(stats).not_to_contain_text(re.compile('灰色係最大一條|數字係魚獲條數|頭 [0-9]+ 位'))
    slot = stats.locator('.ms-card').filter(has=page.get_by_role('heading', name='你最常中魚嘅時段'))
    expect(slot.locator('p.ms-sub')).to_contain_text('按魚獲時間計')
    monthly = stats.locator('.ms-card').filter(has=page.get_by_role('heading', name='每月魚獲'))
    expect(monthly.locator('p.ms-sub')).to_have_text('最近 3 個月')
    expect(monthly.locator('em')).to_have_text(['9月', '10月', '11月'])
    expect(monthly.get_by_role('img')).to_have_accessible_name(re.compile('9月：.*11月：'))
    assert monthly.locator('i').all_text_contents()[-1] != '0'
    shot(page, 'stats-monthly', monthly)
    page.evaluate('window.v224Catches=state.catches; state.catches=[]; renderMyView()')
    expect(monthly.locator('p.ms-sub')).to_have_text('最近 3 個月未有魚獲記錄')
    expect(monthly.locator('em')).to_have_text(['9月', '10月', '11月'])
    print('PASS three removed statistics subtitles, retained charts and chips, both monthly subtitles')


def biggest_record(page):
    my = P2['active_view'](page, 'my')
    my.get_by_role('button', name='魚獲記錄').click()
    card = my.locator('.biggest-card')
    for filled, label in ((False, 'empty'), (True, 'fish')):
        if filled:
            page.evaluate('state.catches=v224Catches; renderMyView()')
            expect(card.locator('.biggest-species, .biggest-weight')).to_have_count(2)
        else:
            expect(card.get_by_role('button', name='記錄第一條魚')).to_be_visible()
        expect(card.locator('.biggest-badge')).to_have_text('我的最重紀錄')
        expect(card.locator('.biggest-note')).to_contain_text('個人紀錄')
        assert card.evaluate("""el => {
          const style = getComputedStyle(el);
          const alpha = Number(style.backgroundColor.split(',').at(-1).replace(')', ''));
          return alpha > 0 && alpha <= .48 && style.backgroundImage.match(/linear-gradient/g)?.length === 1;
        }""")
        for hour, sky in ((10, 'day'), (20, 'night')):
            V222['set_contrast_time'](page, hour)
            scroll_to(card)
            score = measure_glass_contrast(page, '.biggest-card')
            assert score[0] >= 4.5, (label, sky, score)
            shot(page, f'biggest-{label}-{sky}', card)
            print(f'PASS biggest {label} {sky}: {score[0]:.2f}:1 contrast')


def home_photos(page):
    page.locator('#bottom-nav [data-view="home"]').click()
    home = P2['active_view'](page, 'home')
    cards = home.locator('.ui-home-catch')
    expect(cards).to_have_count(3)
    expect(home.get_by_role('button', name='更多', exact=True)).to_be_visible()
    boxes = cards.evaluate_all("""els => els.map(el => {
      const card = el.getBoundingClientRect();
      const photo = el.querySelector('.ui-home-catch-photo').getBoundingClientRect();
      const style = getComputedStyle(el.querySelector('.ui-home-catch-photo'));
      return {y:card.top, top:photo.top - card.top, left:photo.left - card.left, right:card.right - photo.right,
        bottomGap:el.querySelector('strong').getBoundingClientRect().top - photo.bottom,
        margins:[style.marginTop, style.marginRight, style.marginBottom, style.marginLeft],
        nameSize:getComputedStyle(el.querySelector('strong')).fontSize, dateSize:getComputedStyle(el.querySelector('time')).fontSize};
    })""")
    assert len({round(b['y'], 1) for b in boxes}) == 1
    for box in boxes:
        gaps = [box[k] for k in ('top', 'left', 'right', 'bottomGap')]
        assert min(gaps) >= 4 and max(gaps) - min(gaps) <= 2, box
        assert len(set(box['margins'])) == 1 and float(box['margins'][0][:-2]) >= 4, box
        assert (box['nameSize'], box['dateSize']) == ('15px', '13px'), box
    shot(page, 'home-photo-insets', home.locator('.ui-home-catches'))
    page.evaluate('state.catches=[]; renderHomeView()')
    expect(home.locator('.ui-home-empty')).to_contain_text('仲未有魚獲')
    expect(cards).to_have_count(0)
    print('PASS three recent catch cards with even photo insets, 15px names and 13px dates, More and empty state')


def species_card(page):
    page.evaluate("""() => {
      state.formSuccess=false;
      state.selectedSpecies=null;
      state.skipRecordTripDialogOnce=true;
      switchView('record');
    }""")
    outer = page.locator('#view-record.active .record-species-card')
    image = re.compile(r'linear-gradient.*lau-fau-shan\.webp')
    labels = '.record-species-card .form-label, #species-pin-help'
    expect(outer).to_have_css('background-image', image)
    expect(outer).to_have_css('background-size', 'cover, cover')
    expect(outer.locator('.form-label')).to_contain_text('魚種')
    expect(outer.locator('#species-pin-help')).to_have_text('長按可收藏')
    for selected in (False, True):
        if selected:
            outer.locator('.sp-card[data-species="泥鯭"]').click()
            chosen = outer.locator('.sp-card-detail')
            expect(chosen).to_have_css('background-image', 'none')
            expect(chosen.locator('.sp-name')).to_have_text('泥鯭')
            assert chosen.evaluate("""el => el.querySelector('.sp-name').getBoundingClientRect().bottom
              < el.querySelector('.sp-detail-photo').getBoundingClientRect().top""")
            V222['assert_hit'](page, outer.get_by_role('button', name='更改魚種'))
            chosen.press('Shift+F10')
            expect(chosen.locator('.sp-detail-photo .sp-pin-mark')).to_be_visible()
            chosen.press('Shift+F10')
            expect(chosen.locator('.sp-pin-mark')).to_have_count(0)
        expect(outer).to_have_css('background-image', image)
        for hour, sky in ((10, 'day'), (20, 'night')):
            V222['set_contrast_time'](page, hour)
            scroll_to(outer.locator('.form-label'))
            if selected:
                scroll_to(chosen)
            selector = labels + (', .sp-card-detail .sp-name, .sp-change-btn' if selected else '')
            score = measure_glass_contrast(page, selector)
            assert score[0] >= 4.5, (selected, sky, score)
            print(f'PASS fish outer card {selected=} {sky}: {score[0]:.2f}:1 contrast')
        V222['now'](page)
        shot(page, f'species-{"selected" if selected else "unselected"}', outer.locator('.form-label'))
    outer.get_by_role('button', name='更改魚種').click()
    expect(outer.locator('.sp-card-detail')).to_have_count(0)


def supplement_unit_field(page, sheet):
    field = sheet.locator('.supplement-weight-field')
    weight = field.locator('#supplement-weight')
    unit = field.get_by_role('combobox', name='重量單位')
    expect(unit).to_have_css('appearance', 'none')
    assert field.evaluate("""el => {
      const input = el.querySelector('input'), select = el.querySelector('select');
      const a=input.getBoundingClientRect(), b=select.getBoundingClientRect();
      const arrow=getComputedStyle(select.parentElement, '::after');
      return a.top === b.top && a.height === b.height && a.height >= 44 && Math.abs(a.right - b.left) < 1
        && getComputedStyle(input).borderRightWidth === '0px'
        && getComputedStyle(select).borderLeftWidth === '0px'
        && getComputedStyle(input).backgroundColor === 'rgba(0, 0, 0, 0)'
        && getComputedStyle(select).backgroundColor === 'rgba(0, 0, 0, 0)'
        && arrow.pointerEvents === 'none' && arrow.content !== 'none';
    }""")
    weight.focus()
    expect(field).to_have_css('outline-width', '2px')
    weight.press('Tab')
    expect(unit).to_be_focused()
    expect(field).to_have_css('outline-width', '2px')
    first = unit.locator('option').first.get_attribute('value')
    last = unit.locator('option').last.get_attribute('value')
    unit.select_option(last)
    unit.press('Home')
    expect(unit).to_have_value(first)
    unit.select_option('jin')
    expect(unit).to_have_value('jin')
    unit.select_option('kg')
    expect(unit).to_have_value('kg')
    weight.focus()
    background = field.evaluate('el => getComputedStyle(el).backgroundColor')
    foreground = unit.evaluate('el => getComputedStyle(el).color')
    low, high = sorted(luminance(tuple(map(int, re.findall(r'\d+', color)))) for color in (background, foreground))
    assert (high + .05) / (low + .05) >= 4.5
    shot(page, 'supplement-unit-field')
    print('PASS supplement field shares a background, border and focus outline with a CSS chevron and keyboard access')


if __name__ == '__main__':
    with ThreadingHTTPServer(('127.0.0.1', 0), partial(P2['QuietHandler'], directory=ROOT)) as server, sync_playwright() as playwright:
        Thread(target=server.serve_forever, daemon=True).start()
        origin = f'http://127.0.0.1:{server.server_port}'
        browser = playwright.chromium.launch()
        page, check = P2['make_page'](browser, origin, (390, 844), configure=V218['configure_ios'])
        trip_tab(page)
        statistics(page)
        biggest_record(page)
        home_photos(page)
        species_card(page)
        V223['check_reviews'](page, check, capture=shot, check_dialog=supplement_unit_field)
        assert not check['errors'] and not check['supabase'], check
        browser.close()
        print('PASS v224 all nine requirements with 0 page errors and no backend requests')
