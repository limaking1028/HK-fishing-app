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

            # Stub external CDNs/APIs so test is 100% deterministic
            page.route('**/*supabase.co/**', lambda r: r.fulfill(status=200, content_type='application/json', body='[]'))
            page.route('**/*open-meteo.com/**', lambda r: r.fulfill(
                status=200, content_type='application/json',
                body='{"current":{"temperature_2m":21.5,"wind_speed_10m":12.4,"weather_code":1}}'
            ))
            page.route('**/*maptiler.com/**', lambda r: r.fulfill(status=200, content_type='image/png', body=b''))
            page.route('**/*cartocdn.com/**', lambda r: r.fulfill(status=200, content_type='image/png', body=b''))

            page.goto(f'{base}/index.html?view=home', wait_until='domcontentloaded', timeout=25000)
            page.wait_for_selector('#view-home.active .ui-home-hero-actions', timeout=15000)
            page.wait_for_timeout(1200)

            # 1. Verify Home Dual-CTA Hero & Compact AI Co-build card positioned above Weather
            trip_btn = page.locator('.ui-hero-btn-trip')
            ai_btn = page.locator('.ui-hero-btn-ai')
            assert trip_btn.is_visible(), 'Start trip hero button must be visible'
            assert ai_btn.is_visible(), 'AI quick scan hero button must be visible'
            assert 'AI 即時認魚' in ai_btn.inner_text(), 'AI button copy mismatch'

            ai_card_box = page.locator('#home-ai-collector').bounding_box()
            weather_box = page.locator('#home-summary').bounding_box()
            assert ai_card_box and weather_box, 'Both #home-ai-collector and #home-summary must render'
            assert ai_card_box['y'] < weather_box['y'], 'Compact AI co-build card must remain above Weather/Tides'
            print(f'PASS Home layout: dual Hero CTAs visible, compact AI card y={ai_card_box["y"]:.0f} < weather y={weather_box["y"]:.0f}')

            if SHOT_DIR:
                SHOT_DIR.mkdir(parents=True, exist_ok=True)
                page.screenshot(path=str(SHOT_DIR / 'v19_home_390x844.png'))

            # 2. Verify clicking Home AI Quick Scan opens Guest prompt cleanly
            ai_btn.click()
            page.wait_for_selector('#ai-quick-scan-dialog[open]', timeout=5000)
            qs_text = page.locator('#ai-quick-scan-dialog').inner_text()
            assert 'AI 即時認魚' in qs_text and '每日免費' in qs_text, f'Unexpected quick scan modal: {qs_text}'
            if SHOT_DIR:
                page.screenshot(path=str(SHOT_DIR / 'v19_ai_quick_scan_guest.png'))
            page.locator('#ai-quick-scan-dialog [data-qs-close]').first.click()
            print('PASS Home AI Quick Scan guest modal')

            # 3. Switch to Map tab as guest (0 GPS catches) — map MUST display immediately with 30 public spots
            page.locator('#bottom-nav .nav-item[data-view="map"]').click()
            page.wait_for_selector('#view-map.active .smap-shell', timeout=8000)
            page.wait_for_timeout(400)
            count_text = page.locator('#smap-count-pill').inner_text()
            assert '30 個公點' in count_text, f'Expected 30 public spots, got: {count_text}'

            # Verify exactly 4 filter chips (全部 / 近我 / 官方釣魚區 / 新手友善)
            assert page.locator('[data-smap-filter]').count() == 4, 'Filter bar must have exactly 4 chips'

            # Capture clean HK-wide map screenshot (public spots only)
            if SHOT_DIR:
                page.screenshot(path=str(SHOT_DIR / 'v19_map_spots_clean_390x844.png'))

            # Turn ON Tide Stations too and capture screenshot with both layers active
            page.locator('[data-smap-layer="tides"]').click()
            page.wait_for_timeout(250)
            assert page.locator('.smap-tide-pill').count() >= 10, 'Compact tide pills should render when enabled'
            if SHOT_DIR:
                page.screenshot(path=str(SHOT_DIR / 'v19_map_spots_and_tides_390x844.png'))
            page.locator('[data-smap-layer="tides"]').click()

            # Toggle Satellite basemap
            sat_btn = page.locator('#smap-basemap-btn')
            assert sat_btn.inner_text().strip() == '衛星'
            sat_btn.click()
            assert sat_btn.inner_text().strip() == '街道'
            sat_btn.click()

            # Filter to official fishing zones (3 spots)
            page.locator('[data-smap-filter="official"]').click()
            assert '3 個公點' in page.locator('#smap-count-pill').inner_text(), 'Official filter should show 3 LCSD zones'

            # Switch to List view & open Spot Detail Bottom Sheet
            page.locator('#smap-mode-btn').click()
            page.wait_for_selector('.smap-list-card', timeout=5000)
            assert page.locator('.smap-list-card').count() == 3, 'List view should show 3 official zones'
            page.locator('.smap-list-card').first.click()
            page.wait_for_selector('#spot-detail-dialog[open]', timeout=5000)
            detail_text = page.locator('#spot-detail-dialog').inner_text()
            assert '釣況與魚種' in detail_text and '交通與設施' in detail_text
            assert '一鍵導航' in detail_text and '喺呢度開啟行程' in detail_text
            assert '達 10 條／3 位釣友' not in detail_text, 'Threshold hint should be removed'
            assert page.locator('#spot-detail-dialog .smap-detail-badges').count() == 0, 'Top category badges should be removed'
            assert page.locator('#spot-detail-dialog h3.smap-toxic-heading').count() == 1, 'Toxic heading must be stacked h3'
            for forbidden in ['🐟', '📊', '🚇', '🚻', '💡', '🅿️', '🛒', '🧭', '🎣']:
                assert forbidden not in detail_text, f'Forbidden emoji {forbidden} found in spot detail'
            h_fishing = page.locator('#spot-detail-dialog').bounding_box()['height']
            if SHOT_DIR:
                page.screenshot(path=str(SHOT_DIR / 'v19_spot_detail_fishing_390x844.png'))

            # Switch to Tab 2 (交通與設施) and verify ZERO height jump
            page.locator('#spot-detail-dialog [data-smap-tab="facilities"]').click()
            fac_panel = page.locator('#spot-detail-dialog [data-smap-panel="facilities"]')
            assert fac_panel.is_visible(), 'Facilities tab panel should be visible'
            h_facilities = page.locator('#spot-detail-dialog').bounding_box()['height']
            assert abs(h_fishing - h_facilities) <= 2, f'Tab height jumped: fishing={h_fishing}, facilities={h_facilities}'
            fac_text = fac_panel.inner_text()
            assert '交通' in fac_text and '廁所' in fac_text and '泊車' in fac_text
            for forbidden in ['🚇', '🚻', '💡', '🅿️', '🛒', '⚠️']:
                assert forbidden not in fac_text, f'Forbidden emoji {forbidden} found in facilities panel'
            if SHOT_DIR:
                page.screenshot(path=str(SHOT_DIR / 'v19_spot_detail_facilities_390x844.png'))

            # 4. Verify Map -> 喺呢度開啟行程 -> 取消 returns to Map (never legacy Lau Fau Shan screen)
            page.evaluate("""() => {
                state.user = { id: 'test-u1', email: 'test@example.com' };
            }""")
            page.locator('#spot-detail-dialog [data-smap-trip]').click()
            page.wait_for_selector('#view-trips.active .trip-picker', timeout=5000)
            assert page.locator('#view-trips .trip-start-card').count() == 0
            page.locator('#view-trips .trip-picker-actions .btn-outline').click()
            page.wait_for_selector('#view-map.active', timeout=5000)
            assert '準備好去釣魚？' not in page.content(), 'Legacy Lau Fau Shan screen must not exist'
            print(f'PASS Public Spots Map: 4 filters, equal tab height ({h_fishing:.0f}px == {h_facilities:.0f}px), compact markers & tides, Start Trip -> Cancel')

            # 5. Verify logged-in AI Quick Scan Picker & Result screenshots/UI
            page.evaluate("""() => {
                window.aiIdentifyLib.getState = () => ({ quota: { remaining: 5, limit: 5, bonus_unlock_amount: 2, bonus_claimed: false, global_exhausted: false, is_admin: false } });
                window.aiIdentifyLib.quotaBadgeText = () => '今日剩 5/5';
                window.aiQuickScanLib.open();
            }""")
            page.wait_for_selector('#ai-quick-scan-dialog[open]', timeout=5000)
            pick_text = page.locator('#ai-quick-scan-dialog').inner_text()
            assert '即場影相認魚' in pick_text and '手機舊相上載' in pick_text
            assert '打開相機即時辨識' not in pick_text and '舊相、朋友相都認得' not in pick_text
            assert '唔使開行程都認得' not in pick_text and '相片傳送前會自動移除' not in pick_text
            if SHOT_DIR:
                page.screenshot(path=str(SHOT_DIR / 'v19_ai_quick_scan_picker_390x844.png'))

            # Trigger mock AI scan result + donate state
            page.evaluate("""async () => {
                window.aiIdentifyLib.identifyStandaloneFile = async () => ({
                    status: 'result',
                    cleanBlob: new Blob(['x'], { type: 'image/jpeg' }),
                    logId: 'mock-log-1',
                    result: {
                        multiple_fish: true,
                        hazard_level: 'none',
                        candidates: [
                            { species_name: '馬友', scientific_name: 'Eleutheronema tetradactylum', confidence: 'medium', in_catalog: true, reason_zh_hk: '體長銀白，胸鰭下方具絲狀游離鰭條，係香港常見高價海魚。' },
                            { species_name: '盲鰽', in_catalog: true, confidence: 'low' }
                        ]
                    }
                });
                const dt = new DataTransfer();
                dt.items.add(new File([new Uint8Array([137,80,78,71])], 'fish.png', { type: 'image/png' }));
                const origPick = window.hkfPickAlbumPhotos;
                window.hkfPickAlbumPhotos = async () => [dt.files[0]];
                document.querySelector('#ai-quick-scan-dialog [data-qs-album]').click();
                window.hkfPickAlbumPhotos = origPick;
            }""")
            page.wait_for_selector('#ai-quick-scan-dialog .ai-qs-species', timeout=5000)
            res_text = page.locator('#ai-quick-scan-dialog').inner_text()
            assert '馬友' in res_text and '記錄呢條魚' in res_text
            assert '已自動填好相片同魚種' not in res_text
            if SHOT_DIR:
                page.screenshot(path=str(SHOT_DIR / 'v19_ai_quick_scan_result_390x844.png'))
            page.locator('#ai-quick-scan-dialog [data-qs-close]').first.click()
            print('PASS Logged-in AI Quick Scan picker & result modals')

            assert not errors, f'Console/page errors detected: {errors}'
            browser.close()
    finally:
        httpd.shutdown()
    print('ALL V1.9 E2E CHECKS PASSED!')


if __name__ == '__main__':
    run()
