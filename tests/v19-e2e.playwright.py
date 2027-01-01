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
            assert '官方釣魚區' in detail_text and '一鍵導航' in detail_text and '喺呢度開啟行程' in detail_text
            if SHOT_DIR:
                page.screenshot(path=str(SHOT_DIR / 'v19_spot_detail_390x844.png'))
            page.locator('#spot-detail-dialog [data-smap-close]').click()
            print('PASS Public Spots Map: guest view, 30 spots, official filter (3), list view, satellite toggle & detail sheet')

            # Back to map mode screenshot
            page.locator('[data-smap-filter="all"]').click()
            page.locator('#smap-mode-btn').click()
            page.wait_for_timeout(300)
            if SHOT_DIR:
                page.screenshot(path=str(SHOT_DIR / 'v19_map_390x844.png'))

            assert not errors, f'Console/page errors detected: {errors}'
            browser.close()
    finally:
        httpd.shutdown()
    print('ALL V1.9 E2E CHECKS PASSED!')


if __name__ == '__main__':
    run()
