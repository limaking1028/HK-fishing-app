#!/usr/bin/env python3
"""V1.9 E2E verification: Home dual-CTA + Compact AI Co-build + AI Quick Scan + Public Spots Map."""
import http.server
import os
import socketserver
import threading
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
SHOT_DIR = Path(os.environ.get('V19_SHOT_DIR', '')) if os.environ.get('V19_SHOT_DIR') else None


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def log_message(self, format, *args):
        pass


def start_server():
    httpd = socketserver.TCPServer(('127.0.0.1', 0), QuietHandler)
    port = httpd.server_address[1]
    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()
    return httpd, port


def run():
    httpd, port = start_server()
    base = f'http://127.0.0.1:{port}'
    errors = []

    try:
        with sync_playwright() as p:
            browser = p.chromium.launch()
            ctx = browser.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2)
            page = ctx.new_page()
            page.on('pageerror', lambda err: errors.append(f'pageerror: {err}'))

            # Stub external CDNs/APIs so test is 100% deterministic (includes past_days=1 + 7 forecast days)
            page.route('**/*supabase.co/**', lambda r: r.fulfill(status=200, content_type='application/json', body='[]'))
            wx_payload = (
                '{"current":{"time":"2027-01-02T10:00","temperature_2m":21.5,"wind_speed_10m":10.4,'
                '"weather_code":1,"precipitation":0,"pressure_msl":1016},'
                '"hourly":{"time":["2027-01-02T10:00","2027-01-02T11:00"],"temperature_2m":[21.5,22.0],'
                '"precipitation":[0,0],"wind_speed_10m":[10.4,11.0],"wind_direction_10m":[90,95],"weather_code":[1,1]},'
                '"daily":{"time":["2027-01-01","2027-01-02","2027-01-03","2027-01-04","2027-01-05","2027-01-06","2027-01-07","2027-01-08"],'
                '"weather_code":[63,1,0,2,3,61,1,0],'
                '"temperature_2m_max":[18,23,24,22,21,19,22,24],'
                '"temperature_2m_min":[14,18,19,17,16,15,17,18],'
                '"precipitation_probability_max":[85,10,5,20,30,75,15,10],'
                '"wind_speed_10m_max":[40,12,9,18,24,36,14,11]}}'
            )
            def handle_open_meteo(route):
                url = route.request.url
                import urllib.parse
                qs = urllib.parse.parse_qs(urllib.parse.urlparse(url).query)
                lats = qs.get('latitude', [''])[0].split(',')
                if len(lats) > 1:
                    body = '[' + ','.join([wx_payload] * len(lats)) + ']'
                else:
                    body = wx_payload
                route.fulfill(status=200, content_type='application/json', body=body)

            page.route('**/*open-meteo.com/**', handle_open_meteo)
            page.route('**/*maptiler.com/**', lambda r: r.fulfill(status=200, content_type='image/png', body=b''))
            page.route('**/*cartocdn.com/**', lambda r: r.fulfill(status=200, content_type='image/png', body=b''))

            page.goto(f'{base}/index.html?view=home', wait_until='domcontentloaded', timeout=25000)
            page.wait_for_selector('#view-home.active .ui-home-hero-actions', timeout=15000)
            page.wait_for_timeout(1200)

            # 1. Verify Home Dual-CTA Hero (no icons, uniform border, 20px title), Compact AI Co-build card above Weather, and compact Fishing Index strip
            trip_btn = page.locator('.ui-hero-btn-trip')
            ai_btn = page.locator('.ui-hero-btn-ai')
            assert trip_btn.is_visible(), 'Start trip hero button must be visible'
            assert ai_btn.is_visible(), 'AI quick scan hero button must be visible'
            assert 'AI 即時認魚' in ai_btn.inner_text(), 'AI button copy mismatch'
            assert page.locator('.ui-home-hero-actions .ui-hero-btn-icon').count() == 0, 'Hero icons must be removed'
            trip_border = page.evaluate("getComputedStyle(document.querySelector('.ui-hero-btn-trip')).borderColor")
            ai_border = page.evaluate("getComputedStyle(document.querySelector('.ui-hero-btn-ai')).borderColor")
            assert trip_border == ai_border, f'Hero borders must match: {trip_border} vs {ai_border}'

            ai_card_box = page.locator('#home-ai-collector').bounding_box()
            weather_box = page.locator('#home-summary').bounding_box()
            assert ai_card_box and weather_box, 'Both #home-ai-collector and #home-summary must render'
            assert ai_card_box['y'] < weather_box['y'], 'Compact AI co-build card must remain above Weather/Tides'
            pulse_bar = page.locator('#home-pulse-bar')
            pulse_box = pulse_bar.bounding_box()
            carpool_box = page.locator('#home-carpool-banner').bounding_box()
            shortcuts_box = page.locator('#view-home .ui-home-shortcuts').bounding_box()
            assert pulse_box and carpool_box and shortcuts_box, 'Carpool, Pulse card, and Shortcuts must render'
            assert carpool_box['y'] < pulse_box['y'] < shortcuts_box['y'], f'Pulse card must sit below Carpool and above Shortcuts: carpool={carpool_box["y"]:.0f}, pulse={pulse_box["y"]:.0f}, shortcuts={shortcuts_box["y"]:.0f}'
            pulse_bar_text = pulse_bar.inner_text()
            assert '今日出釣指數' in pulse_bar_text and '分' in pulse_bar_text and '推薦釣點' in pulse_bar_text and '推薦：' in pulse_bar_text, f'Unexpected Home pulse bar: {pulse_bar_text}'
            assert page.locator('#home-summary .pulse-week-bars').count() == 0, 'Home card must NOT show 7-day mini bars'
            assert page.locator('#home-ai-collector .ai-home-btn svg').count() == 0, 'AI collector button must have no left icon'
            assert page.locator('#home-ai-collector .ai-home-btn .ai-home-btn-arrow').count() == 0, 'AI collector button must have no right arrow'
            overflow = page.evaluate("document.documentElement.scrollWidth - window.innerWidth")
            assert overflow <= 1, f'Home view overflowed horizontally by {overflow}px'
            print(f'PASS Home layout: Pulse below Carpool ({carpool_box["y"]:.0f} < {pulse_box["y"]:.0f} < {shortcuts_box["y"]:.0f}), 0px h-overflow, AI card y={ai_card_box["y"]:.0f} < weather y={weather_box["y"]:.0f}')

            # Verify openCelebrationShareModal works with weight_kg (regression test for getWeightUnit crash)
            page.evaluate("""() => {
                window.openCelebrationShareModal({
                    id: 'cel-test-1',
                    name: '測試釣友',
                    caption: '🏆 恭喜登上重量王者榜！',
                    species: '黃腳鱲',
                    weight_kg: 1.25,
                    public_area: '西貢',
                    created_at: '2027-01-02T08:00:00Z'
                });
            }""")
            page.wait_for_selector('#celebration-share-dialog[open] [data-cel-act="wa-link"]', timeout=5000)
            page.locator('#celebration-share-dialog [data-close]').click()
            print('PASS Celebration WhatsApp share modal opens cleanly with weight_kg')

            if SHOT_DIR:
                SHOT_DIR.mkdir(parents=True, exist_ok=True)
                page.screenshot(path=str(SHOT_DIR / 'v19_home_390x844.png'))

            # 1b. Verify 「石刹」 alias finds 「石剎」 in Fish Atlas via Home shortcut
            page.locator('#view-home .ui-home-shortcuts button', has_text='魚類百科').click()
            page.wait_for_selector('.fish-atlas-search', timeout=5000)
            page.locator('.fish-atlas-search').fill('石刹')
            page.wait_for_timeout(150)
            assert '石剎' in page.locator('.fish-atlas-grid').inner_text(), 'Searching 石刹 must find 石剎'
            page.locator('#bottom-nav .nav-item[data-view="home"]').click()
            page.wait_for_selector('#view-home.active .ui-hero-btn-ai', timeout=5000)
            print('PASS Fish Atlas alias search: 石刹 -> 石剎')

            # 2. Verify clicking Home AI Quick Scan opens Guest prompt cleanly
            ai_btn.click()
            page.wait_for_selector('#ai-quick-scan-dialog[open]', timeout=5000)
            qs_text = page.locator('#ai-quick-scan-dialog').inner_text()
            assert 'AI 即時認魚' in qs_text and '每日免費' in qs_text, f'Unexpected quick scan modal: {qs_text}'
            if SHOT_DIR:
                page.screenshot(path=str(SHOT_DIR / 'v19_ai_quick_scan_guest.png'))
            page.locator('#ai-quick-scan-dialog [data-qs-close]').first.click()
            print('PASS Home AI Quick Scan guest modal')

            # 3. Verify Home Pulse shows 「黃金時間：」 and clicking anywhere on the card jumps straight to Spots 「今日釣況」 tab!
            home_rec_txt = page.locator('#home-pulse-bar [data-pulse-rec]').inner_text()
            assert '黃金時間：' in home_rec_txt, f'Expected 黃金時間： in Home Pulse bar, got: {home_rec_txt}'
            page.locator('#home-pulse-bar .home-pulse-k').click()
            page.wait_for_selector('#view-map.active .pulse-shell', timeout=8000)
            page.wait_for_timeout(300)
            pulse_text = page.locator('#smap-pulse-wrap').inner_text()
            pulse_score = page.locator('.pulse-score-num').inner_text().strip()
            assert '今日全港基準' in pulse_text and '本週最靚日' in pulse_text and '天氣潮汐' in pulse_text
            assert '未來 7 日出釣指數' not in pulse_text and page.locator('#pulse-week-card').count() == 0, '7-day card must be removed'
            assert '公點' not in pulse_text, f'Pulse tab must not contain old word 公點: {pulse_text}'
            assert page.locator('#pulse-top-spots-card .pulse-spot-row').count() == 3, 'Must render Top 3 Spots board'
            assert page.locator('#pulse-top-spots-card .pulse-spot-meta').count() == 3, 'Each Top 3 spot must show differentiated venue meta line'
            assert page.locator('#pulse-top-species-card .pulse-sp-row').count() == 3, 'Must render Top 3 Species board'
            spots_box = page.locator('#pulse-top-spots-card').bounding_box()
            sp_box = page.locator('#pulse-top-species-card').bounding_box()
            assert spots_box and sp_box and spots_box['y'] < sp_box['y'], 'Top 3 Spots must sit above Top 3 Species'
            if SHOT_DIR:
                page.screenshot(path=str(SHOT_DIR / 'v19_pulse_tab_390x844.png'))
                page.locator('#pulse-top-species-card').scroll_into_view_if_needed()
                page.wait_for_timeout(150)
                page.screenshot(path=str(SHOT_DIR / 'v19_pulse_bottom_390x844.png'))
            # Verify Pulse Hero right-side buttons have identical shape/size, tight vertical gap, and 15px golden window
            best_box = page.locator('.pulse-hero .pulse-best-summary').bounding_box()
            wx_box = page.locator('.pulse-hero .pulse-wx-btn').bounding_box()
            assert best_box and wx_box, 'Pulse Hero right buttons must render'
            assert abs(best_box['width'] - wx_box['width']) <= 2, f'Hero right button widths must match: best={best_box["width"]} vs wx={wx_box["width"]}'
            assert abs(best_box['height'] - wx_box['height']) <= 4, f'Hero right button heights must match: best={best_box["height"]} vs wx={wx_box["height"]}'
            btn_gap = wx_box['y'] - (best_box['y'] + best_box['height'])
            assert 4 <= btn_gap <= 12, f'Expected tight vertical gap between right buttons, got {btn_gap:.1f}px'
            best_r = page.evaluate("getComputedStyle(document.querySelector('.pulse-hero .pulse-best-summary')).borderRadius")
            wx_r = page.evaluate("getComputedStyle(document.querySelector('.pulse-hero .pulse-wx-btn')).borderRadius")
            assert best_r == wx_r == '13px', f'Hero right button borderRadius must match (13px): best={best_r}, wx={wx_r}'
            hero_sub_font = page.evaluate("getComputedStyle(document.querySelector('.pulse-hero .pulse-hero-sub')).fontSize")
            assert hero_sub_font == '15px', f'Expected 15px golden window font, got {hero_sub_font}'
            # Tap Hero 「天氣潮汐 ›」 -> switch to 天氣 sub-tab and verify exact score parity!
            page.locator('.pulse-hero .pulse-wx-btn').click()
            page.wait_for_selector('#view-weather.active', timeout=5000)
            page.evaluate("switchWeatherTab('weather')")
            page.wait_for_selector('#view-weather .wx-gauge-val', timeout=8000)
            wx_score = page.locator('#view-weather .wx-gauge-val').inner_text().strip()
            assert wx_score == pulse_score, f'Score mismatch: Pulse={pulse_score} vs Weather={wx_score}'
            page.evaluate("switchView('map')")
            page.wait_for_selector('#view-map.active', timeout=5000)
            print(f'PASS Score parity across Home / Pulse / Weather: {pulse_score} == {wx_score}')

            # 4. Switch to 「地圖」 tab — verify clean 3-tab bar, NO filter bar on Map, 公開釣點 (30) on layer pill, NO floating count badge
            page.locator('[data-smap-view="map"]').click()
            page.wait_for_selector('#smap-map-box:not([hidden])', timeout=5000)
            page.wait_for_timeout(400)
            assert page.locator('#smap-filter-row').is_hidden(), 'Map tab must NOT show redundant filter strip'
            assert page.locator('#smap-layers-row').is_visible(), 'Map tab must show 3 layer toggles'
            assert page.locator('#smap-count-pill').count() == 0, 'Floating count badge must be removed from map'
            layers_text = page.locator('#smap-layers-row').inner_text()
            assert '公開釣點 (30)' in layers_text and '公點' not in layers_text, f'Expected 公開釣點 (30) in layer toggles, got: {layers_text}'
            for bad_emoji in ('📍', '🟠', '🌊'):
                assert bad_emoji not in layers_text, f'Layer pill must not contain emoji {bad_emoji}: {layers_text}'
            map_rect = page.locator('#smap-map-box').bounding_box()
            nav_rect = page.locator('#bottom-nav').bounding_box()
            assert map_rect and nav_rect, 'Map box and bottom nav must render'
            assert map_rect['y'] + map_rect['height'] <= nav_rect['y'] + 1, f'Map box overflows bottom nav: mapBottom={map_rect["y"] + map_rect["height"]:.1f} > navTop={nav_rect["y"]:.1f}'
            assert page.locator('#map-canvas .leaflet-pane').count() >= 1, 'Leaflet map panes must be attached to #map-canvas'
            if SHOT_DIR:
                page.screenshot(path=str(SHOT_DIR / 'v19_map_spots_clean_390x844.png'))

            # 4b. Blank-map regression: Map -> Home -> 推薦釣點 (Pulse) -> 地圖 tab MUST re-mount Leaflet on fresh #map-canvas
            page.evaluate("switchView('home')")
            page.wait_for_selector('#view-home.active', timeout=5000)
            page.locator('#home-pulse-bar .home-pulse-more').click()
            page.wait_for_selector('#view-map.active #smap-pulse-wrap:not([hidden])', timeout=5000)
            page.locator('[data-smap-view="map"]').click()
            page.wait_for_selector('#map-canvas .smap-pin-wrap', timeout=5000)
            page.wait_for_timeout(250)
            assert page.locator('#map-canvas .leaflet-pane').count() >= 1, 'Leaflet panes must be mounted on fresh #map-canvas'
            assert page.locator('#map-canvas .smap-pin-wrap').count() >= 5, 'Map pins must render after Home -> Pulse -> Map round-trip'
            print('PASS Blank-map regression (Map -> Home -> Pulse -> Map re-mounts Leaflet cleanly)')

            # Turn ON Tide Stations too and verify distinct SVG radar tide cards (no arrow emojis)
            page.locator('[data-smap-layer="tides"]').click()
            page.wait_for_timeout(300)
            assert page.locator('.smap-tide-pill').count() >= 10, 'Distinct tide cards should render when enabled'
            assert page.locator('.smap-tide-pill .smap-tide-icon svg').count() >= 10, 'Tide cards must render radar SVG icon'
            assert page.locator('.smap-tide-pill .smap-tide-arrow').count() >= 10, 'Tide cards must render SVG trend arrow'
            first_tide_txt = page.locator('.smap-tide-pill').first.inner_text()
            for arrow_ch in ('↗', '↘', '→'):
                assert arrow_ch not in first_tide_txt, f'Tide card must not use raw arrow char {arrow_ch}: {first_tide_txt}'
            if SHOT_DIR:
                page.screenshot(path=str(SHOT_DIR / 'v19_map_tides_390x844.png'))
            page.locator('[data-smap-layer="tides"]').click()

            # Toggle Satellite basemap
            sat_btn = page.locator('#smap-basemap-btn')
            assert sat_btn.inner_text().strip() == '衛星'
            sat_btn.click()
            assert sat_btn.inner_text().strip() == '街道'
            sat_btn.click()

            # 5. Switch to 「清單」 tab -> verify 6 region chips, then test 「清單 → 今日釣況」 hiding regression!
            page.locator('[data-smap-view="list"]').click()
            page.wait_for_selector('.smap-list-card', timeout=5000)
            assert page.locator('[data-smap-filter]').count() == 6, 'List tab must have 6 region/sort chips'
            first_fish_txt = page.locator('.smap-list-card .smap-list-fish').first.inner_text()
            assert first_fish_txt.startswith('常見魚類：') and '🐟' not in first_fish_txt, f'Unexpected list fish label: {first_fish_txt}'
            page.locator('[data-smap-view="pulse"]').click()
            page.wait_for_timeout(150)
            assert page.locator('#smap-list-wrap').is_hidden(), 'List wrap MUST be hidden after switching List -> 今日釣況'
            assert page.locator('#smap-pulse-wrap').is_visible(), 'Pulse wrap MUST be visible after switching List -> 今日釣況'
            page.locator('[data-smap-view="list"]').click()
            page.wait_for_selector('.smap-list-card', timeout=5000)
            page.locator('[data-smap-filter="hk_island"]').click()
            assert page.locator('.smap-list-card').count() >= 5, 'HK Island filter should show HK Island spots'
            if SHOT_DIR:
                page.screenshot(path=str(SHOT_DIR / 'v19_list_tab_390x844.png'))

            page.locator('.smap-list-card').first.click()
            page.wait_for_selector('#spot-detail-dialog[open]', timeout=5000)
            detail_text = page.locator('#spot-detail-dialog').inner_text()
            assert '釣況與魚種' in detail_text and '交通與設施' in detail_text
            assert '一鍵導航' in detail_text and '在此位置開啟行程' in detail_text
            assert '喺呢度開啟行程' not in detail_text, 'Old CTA copy should be replaced'
            assert '達 10 條／3 位釣友' not in detail_text, 'Threshold hint should be removed'
            assert page.locator('#spot-detail-dialog .smap-detail-badges').count() == 0, 'Top category badges should be removed'
            assert page.locator('#spot-detail-dialog h3.smap-toxic-heading').count() == 1, 'Toxic heading must be stacked h3'
            for forbidden in ['🐟', '📊', '🚇', '🚻', '💡', '🅿️', '🛒', '🧭', '🎣']:
                assert forbidden not in detail_text, f'Forbidden emoji {forbidden} found in spot detail'
            h_fishing = page.locator('#spot-detail-dialog').bounding_box()['height']

            # Switch to Tab 2 (交通與設施) and verify ZERO height jump + 17px font
            page.locator('#spot-detail-dialog [data-smap-tab="facilities"]').click()
            fac_panel = page.locator('#spot-detail-dialog [data-smap-panel="facilities"]')
            assert fac_panel.is_visible(), 'Facilities tab panel should be visible'
            h_facilities = page.locator('#spot-detail-dialog').bounding_box()['height']
            assert abs(h_fishing - h_facilities) <= 2, f'Tab height jumped: fishing={h_fishing}, facilities={h_facilities}'
            fac_font = page.evaluate("getComputedStyle(document.querySelector('.smap-fac-row')).fontSize")
            assert fac_font == '17px', f'Expected 17px facilities font, got {fac_font}'
            if SHOT_DIR:
                page.screenshot(path=str(SHOT_DIR / 'v19_spot_detail_facilities_390x844.png'))

            # 6. Verify Map -> 在此位置開啟行程 -> 取消 returns to Map (never legacy Lau Fau Shan screen)
            page.evaluate("""() => {
                state.user = { id: 'test-u1', email: 'test@example.com' };
            }""")
            page.locator('#spot-detail-dialog [data-smap-trip]').click()
            page.wait_for_selector('#view-trips.active .trip-picker', timeout=5000)
            assert page.locator('#view-trips .trip-start-card').count() == 0
            page.locator('#view-trips .trip-picker-actions .btn-outline').click()
            page.wait_for_selector('#view-map.active', timeout=5000)
            assert '準備好去釣魚？' not in page.content(), 'Legacy Lau Fau Shan screen must not exist'
            print(f'PASS 3-Tab Spots & Detail: equal tab height ({h_fishing:.0f}px == {h_facilities:.0f}px), 17px facilities, 在此位置開啟行程 -> Cancel')

            # 7. Verify logged-in AI Quick Scan Picker & Result modals (swapped buttons + % confidence + WhatsApp +2 poster share + solid donate border)
            page.evaluate("""() => {
                window.aiIdentifyLib.getState = () => ({ quota: { remaining: 5, limit: 5, bonus_unlock_amount: 2, bonus_claimed: false, global_exhausted: false, is_admin: false } });
                window.aiIdentifyLib.quotaBadgeText = () => '今日剩 5/5';
                window.aiIdentifyLib.identifyStandaloneFile = async () => ({
                    status: 'result',
                    result: {
                        is_fish: true,
                        multiple_fish: false,
                        confidence: 'high',
                        candidates: [{ species_name: '沙鑽', scientific_name: 'Sillago japonica', in_catalog: true, confidence: 'high', confidence_pct: 88, reason_zh_hk: '身體細長呈圓筒狀，吻尖口小。' }]
                    }
                });
                window.hkfPickAlbumPhotos = async () => [new File([new Uint8Array([137,80,78,71,13,10,26,10])], 'fish.png', { type: 'image/png' })];
                window.aiQuickScanLib.open();
            }""")
            page.wait_for_selector('#ai-quick-scan-dialog[open]', timeout=5000)
            pick_text = page.locator('#ai-quick-scan-dialog').inner_text()
            assert '即場影相認魚' in pick_text and '手機舊相上載' in pick_text
            page.locator('#ai-quick-scan-dialog [data-qs-album]').click()
            page.wait_for_selector('#ai-quick-scan-dialog .ai-qs-record-btn', timeout=5000)
            conf_txt = page.locator('#ai-quick-scan-dialog .ai-id-conf').inner_text().strip()
            assert conf_txt == '88%', f'Expected 88% confidence pill, got: {conf_txt}'
            sub_box = page.locator('#ai-quick-scan-dialog .ai-qs-sub-actions').bounding_box()
            rec_box = page.locator('#ai-quick-scan-dialog .ai-qs-record-btn').bounding_box()
            assert sub_box and rec_box and sub_box['y'] < rec_box['y'], f'Sub actions must sit ABOVE record btn: sub={sub_box}, rec={rec_box}'
            wa_btn = page.locator('#ai-quick-scan-dialog [data-qs-share-wa]')
            assert wa_btn.is_visible() and 'WhatsApp' in wa_btn.inner_text() and '+2' in wa_btn.inner_text(), f'Expected WhatsApp +2 share btn, got: {wa_btn.inner_text()}'
            donate_btn = page.locator('#ai-quick-scan-dialog .ai-qs-donate-btn')
            assert donate_btn.inner_text().strip() == '提交照片幫助釣港訓練AI'
            donate_border_style = page.evaluate("getComputedStyle(document.querySelector('#ai-quick-scan-dialog .ai-qs-donate-btn')).borderStyle")
            assert donate_border_style == 'solid', f'Donate button border must be solid, got {donate_border_style}'
            if SHOT_DIR:
                page.screenshot(path=str(SHOT_DIR / 'v19_ai_quick_scan_result_390x844.png'))
            page.locator('#ai-quick-scan-dialog [data-qs-close]').first.click()
            print('PASS Logged-in AI Quick Scan picker & result modal (88% badge + swapped CTAs + WhatsApp +2 share + solid donate border)')

            assert not errors, f'Console/page errors detected: {errors}'
            browser.close()
    finally:
        httpd.shutdown()
    print('ALL V1.9 E2E CHECKS PASSED!')


if __name__ == '__main__':
    run()
