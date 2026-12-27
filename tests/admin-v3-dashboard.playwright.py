"""Offline Playwright verification for Admin v3 dashboard, carpool management, reports, and AI fish samples."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
from threading import Thread
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
PROD_URL = 'https://lucizjohiycxdynrkjus.supabase.co'


def main():
    calls = []
    errors = []

    dashboard_payload = {
        'day': '2026-12-27',
        'as_of': '2026-12-27T01:10:00Z',
        'online_window_minutes': 5,
        'online': 3,
        'push_users': 142,
        'daily': [
            {'d': f'2026-12-{day:02d}', 'u': 6 + (day % 5), 'minutes_total': 15.0 + day, 'minutes_average': 2.1}
            for day in range(14, 28)
        ],
        'reviews': {'weight': 1, 'species': 0, 'bulk': 0},
        'feedback': 2,
        'reports': 0,
        'community_reports': 1,
        'carpool_reports': 1,
        'posts': 4,
        'users_total': 1149,
        'registrations': 3,
        'registrations_7d': 370,
        'first_opens': {
            'today': 19,
            'yesterday': 28,
            'last_7d': 410,
            'today_by_src': {'fb': 12, 'ios_app': 5, 'direct': 2}
        },
        'apple_downloads': {
            'latest_day': '2026-12-25',
            'latest_count': 24,
            'prev_day': '2026-12-24',
            'prev_count': 18,
            'last_7d': 345,
            'recent_days': [
                {'day': f'2026-12-{day:02d}', 'count': 10 + day}
                for day in range(25, 11, -1)
            ]
        },
        'carpool': {'open': 4, 'full': 2, 'upcoming': 6, 'bookings_confirmed': 17, 'bookings_pending': 3},
        'ai_samples': {'total': 520, 'goal': 3000, 'today': 14, 'contributors': 38, 'species_covered': 21},
        'stores': {'apple': {'total': 1313, 'day': '2026-12-25'}},
        'backups': {
            'db-daily': {'status': 'success', 'ran_at': '2026-12-26T23:22:00Z', 'duration_sec': 45, 'summary': 'ok', 'run_url': 'https://github.com/limaking1028/fishport-backup'},
            'photos-weekly': {'status': 'success', 'ran_at': '2026-12-27T00:22:00Z', 'duration_sec': 90, 'summary': 'ok', 'run_url': 'https://github.com/limaking1028/fishport-backup'}
        },
        'gmail': {'unread_count': 1, 'latest_messages': [{'subject': '商戶查詢合作', 'from': 'shop@example.hk', 'received_at': '2026-12-27T00:50:00Z'}], 'checked_at': '2026-12-27T01:00:00Z'}
    }

    page_analytics = {
        'days': 7,
        'since_day': '2026-12-21',
        'today': '2026-12-27',
        'tracking_since': '2026-12-20',
        'total_visits': 750,
        'total_seconds': 25000,
        'pages': [
            {'page': 'home', 'visits': 240, 'users': 53, 'seconds': 6180, 'avg_sec_per_visit': 25.8},
            {'page': 'community_carpool', 'visits': 45, 'users': 18, 'seconds': 1800, 'avg_sec_per_visit': 40.0},
            {'page': 'quick_trip', 'visits': 35, 'users': 20, 'seconds': 735, 'avg_sec_per_visit': 21.0}
        ]
    }

    state = {
        'regions': ['西貢', '流浮山', '大埔', '離島'],
        'trips': [
            {
                'id': 'cp-1', 'kind': 'boat_direct', 'booking_mode': 'in_app',
                'trip_date': '2026-12-30', 'time_range': '07:00–16:00',
                'departure_at': '2026-12-29T23:00:00Z', 'region': '西貢', 'pier': '西貢公眾碼頭',
                'method': '筏釣', 'price_per_person': 500, 'price_note': '包餌',
                'total_seats': 8, 'external_booked_seats': 2, 'confirmed_seats': 3, 'pending_seats': 1,
                'status': 'open', 'cancel_reason': '', 'created_at': '2026-12-27T00:00:00Z',
                'host_id': 'u-1', 'host_name': 'Rico', 'boat_name': 'Rico船家'
            }
        ],
        'cp_reports': [
            {
                'id': 'cpr-1', 'carpool_id': 'cp-1', 'reason': 'scam', 'detail': '訂金說明不清楚',
                'status': 'open', 'admin_note': '', 'handled_at': None,
                'created_at': '2026-12-27T00:30:00Z', 'trip_date': '2026-12-30',
                'region': '西貢', 'pier': '西貢公眾碼頭', 'kind': 'boat_direct',
                'carpool_status': 'open', 'host_id': 'u-1', 'host_name': 'Rico', 'reporter_name': '釣友甲'
            }
        ],
        'ai_items': [
            {
                'id': 'ai-1', 'species': '黃腳鱲', 'storage_path': 'u-1/sample1.jpg',
                'status': 'collected', 'created_at': '2026-12-27T00:10:00Z',
                'user_id': 'u-1', 'display_name': '阿明'
            }
        ]
    }

    supabase_stub = f"""
    window.supabase = {{
      createClient: () => ({{
        auth: {{
          getSession: async () => ({{ data: {{ session: {{ user: {{ id: 'admin-1', email: 'fishport1028@gmail.com' }} }} }} }}),
          signOut: async () => ({{ error: null }})
        }},
        rpc: async (name, args) => window.__mockRpc(name, args || {{}}),
        storage: {{
          from: (bucket) => ({{
            createSignedUrls: async (paths) => ({{
              data: paths.map(p => ({{ path: p, signedUrl: '{PROD_URL}/storage/v1/object/sign/' + bucket + '/' + p + '?token=mock' }})),
              error: null
            }}),
            createSignedUrl: async (p) => ({{
              data: {{ signedUrl: '{PROD_URL}/storage/v1/object/sign/' + bucket + '/' + p + '?token=mock' }},
              error: null
            }})
          }})
        }},
        from: () => ({{
          select: () => ({{ order: () => ({{ order: () => ({{ range: async () => ({{ data: [], error: null }}) }}) }}) }})
        }})
      }})
    }};
    """

    def mock_rpc(name, args):
        calls.append((name, args))
        if name == 'is_admin':
            return {'data': True, 'error': None}
        if name == 'admin_badges':
            return {'data': {'pending_reviews': 1, 'new_feedback': 2}, 'error': None}
        if name == 'admin_dashboard_v2':
            return {'data': dashboard_payload, 'error': None}
        if name == 'admin_page_analytics':
            return {'data': page_analytics, 'error': None}
        if name == 'admin_carpool_overview':
            st = args.get('p_status')
            trips = [t for t in state['trips'] if not st or t['status'] == st]
            return {'data': {
                'enabled': True,
                'counts': {
                    'open': sum(1 for t in state['trips'] if t['status'] == 'open'),
                    'full': sum(1 for t in state['trips'] if t['status'] == 'full'),
                    'cancelled': sum(1 for t in state['trips'] if t['status'] == 'cancelled'),
                    'boat_direct': sum(1 for t in state['trips'] if t['kind'] == 'boat_direct'),
                    'angler_share': sum(1 for t in state['trips'] if t['kind'] != 'boat_direct'),
                    'bookings_confirmed': 17, 'bookings_pending': 3
                },
                'trips': trips
            }, 'error': None}
        if name == 'carpool_get_regions':
            return {'data': list(state['regions']), 'error': None}
        if name == 'admin_set_carpool_regions':
            state['regions'] = list(args['p_regions'])
            return {'data': list(state['regions']), 'error': None}
        if name == 'admin_carpool_cancel':
            for t in state['trips']:
                if t['id'] == args['p_id']:
                    t['status'] = 'cancelled'
                    t['cancel_reason'] = args.get('p_reason') or '管理員下架'
            for r in state['cp_reports']:
                if r['carpool_id'] == args['p_id']:
                    r['carpool_status'] = 'cancelled'
            return {'data': True, 'error': None}
        if name == 'admin_carpool_reports_list':
            st = args.get('p_status')
            rows = [r for r in state['cp_reports'] if not st or r['status'] == st]
            return {'data': rows, 'error': None}
        if name == 'admin_carpool_report_set':
            for r in state['cp_reports']:
                if r['id'] == args['p_id']:
                    r['status'] = args['p_status']
                    r['admin_note'] = args.get('p_note') or ''
            return {'data': True, 'error': None}
        if name == 'ai_fish_samples_admin_list':
            sp = args.get('p_species')
            items = [i for i in state['ai_items'] if not sp or i['species'] == sp]
            return {'data': {
                'enabled': True, 'total': 520 if state['ai_items'] else 519, 'goal': 3000,
                'today': 14, 'contributors': 38,
                'species_counts': [{'species': '黃腳鱲', 'count': len(state['ai_items'])}] if state['ai_items'] else [],
                'items': items
            }, 'error': None}
        if name == 'ai_fish_samples_admin_delete':
            state['ai_items'] = [i for i in state['ai_items'] if i['id'] != args['p_id']]
            return {'data': True, 'error': None}
        if name in ('admin_review_queue', 'admin_review_done', 'admin_lb_pending', 'admin_species_pending', 'admin_reports_list', 'admin_catches_list'):
            return {'data': [], 'error': None}
        if name == 'community_admin_page':
            return {'data': {'reports': [], 'stories': [], 'posts': []}, 'error': None}
        if name == 'admin_center_community_stats':
            return {'data': {'highlights': {}, 'daily': [], 'popular': [], 'active': [], 'keywords': []}, 'error': None}
        return {'data': {}, 'error': None}

    handler = partial(SimpleHTTPRequestHandler, directory=str(ROOT))
    server = ThreadingHTTPServer(('127.0.0.1', 0), handler)
    origin = f'http://127.0.0.1:{server.server_address[1]}'
    Thread(target=server.serve_forever, daemon=True).start()

    try:
        with sync_playwright() as p:
            browser = p.chromium.launch()
            page = browser.new_page(viewport={'width': 1380, 'height': 900})
            page.on('pageerror', lambda e: errors.append(f'pageerror: {e}'))
            page.on('console', lambda m: errors.append(f'console.{m.type}: {m.text}') if m.type == 'error' else None)
            page.route('**/supabase-js*', lambda r: r.fulfill(content_type='application/javascript', body=supabase_stub))
            page.route('https://fonts.googleapis.com/**', lambda r: r.fulfill(content_type='text/css', body=''))
            page.route(f'{PROD_URL}/storage/**', lambda r: r.fulfill(
                content_type='image/svg+xml',
                body='<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><rect width="80" height="80" fill="#0284c7"/></svg>'
            ))
            page.expose_function('__mockRpc', lambda name, args: mock_rpc(name, args))

            # 1. Overview (desktop, light & dark)
            page.goto(origin + '/admin.html#overview')
            expect(page.locator('#dashboard-v2')).to_contain_text('目前在線')
            expect(page.locator('#dashboard-v2')).to_contain_text('已開推送 142 人')
            expect(page.locator('#dashboard-v2')).to_contain_text('今日首次開啟（即時新客）')
            expect(page.locator('#dashboard-v2')).to_contain_text('19')
            expect(page.locator('#dashboard-v2')).to_contain_text('12-25 單日 +24')
            expect(page.locator('#dashboard-v2')).to_contain_text('近 7 日 +345')
            expect(page.locator('#dashboard-v2')).to_contain_text('拼船與 AI 認魚')
            expect(page.locator('#dashboard-v2')).to_contain_text('招募中 4 團')
            expect(page.locator('#dashboard-v2')).to_contain_text('520 / 3,000 張')
            expect(page.locator('#dash-pages-body')).to_contain_text('拼船大廳')
            kpi_box = page.locator('.dash-kpi-grid').bounding_box()
            ops_box = page.locator('.dash-ops-strip').bounding_box()
            assert kpi_box and ops_box and kpi_box['y'] + kpi_box['height'] <= ops_box['y'] + 2, \
                f'Expected ops status strip below core KPI grid (APP downloads): kpi={kpi_box}, ops={ops_box}'
            assert page.evaluate('document.documentElement.scrollWidth <= window.innerWidth + 1'), 'Desktop light horizontal overflow'

            page.locator('.dash-dl-days summary').click()
            expect(page.locator('.dash-dl-grid')).to_contain_text('12-25')

            # Toggle dark mode and verify no overflow
            page.locator('#themeBtn').click()
            assert page.evaluate('document.documentElement.dataset.theme') == 'dark'
            assert page.evaluate('document.documentElement.scrollWidth <= window.innerWidth + 1'), 'Desktop dark horizontal overflow'

            # Mobile viewport check (390x844)
            page.set_viewport_size({'width': 390, 'height': 844})
            page.wait_for_timeout(150)
            assert page.evaluate('document.documentElement.scrollWidth <= window.innerWidth + 1'), 'Mobile overview horizontal overflow'
            page.set_viewport_size({'width': 1380, 'height': 900})

            # 2. Carpool Admin sub-tab
            page.locator('#snav a[data-tab="community"]').click()
            page.get_by_role('tab', name='拼船管理').click()
            expect(page.locator('#main')).to_contain_text('Rico船家')
            expect(page.locator('#cp-regions-card')).to_contain_text('流浮山')

            # Add new region and save
            page.locator('.cp-region-form input[name="new_region"]').fill('屯門')
            page.locator('.cp-region-form button[type="submit"]').click()
            expect(page.locator('#cp-regions-card')).to_contain_text('屯門')
            page.locator('#cp-save-regions-btn').click()
            page.wait_for_timeout(150)
            expect(page.locator('#toast')).to_contain_text('已儲存拼船地區')
            assert '屯門' in state['regions']

            # Cancel trip
            page.get_by_role('button', name='下架').first.click()
            page.locator('#dnote').fill('測試下架')
            page.locator('#dyes').click()
            page.wait_for_timeout(150)
            expect(page.locator('#main')).to_contain_text('已取消')
            assert state['trips'][0]['status'] == 'cancelled'
            expect(page.locator('#main')).to_contain_text('已取消')

            # 3. AI Fish Samples sub-tab
            page.locator('#snav a[data-tab="records"]').click()
            page.get_by_role('tab', name='AI 認魚樣本').click()
            expect(page.locator('#main')).to_contain_text('AI 認魚訓練樣本進度')
            expect(page.locator('#main')).to_contain_text('第二階段（目標 1,500 張）')
            expect(page.locator('#main')).to_contain_text('黃腳鱲')
            page.get_by_role('button', name='剔除樣本').click()
            page.locator('#dyes').click()
            page.wait_for_timeout(150)
            expect(page.locator('#main')).to_contain_text('暫未有 AI 認魚訓練樣本')
            assert len(state['ai_items']) == 0, f'ai_items={state["ai_items"]}, errors={errors}'

            # 4. Carpool Reports in Review -> Reports
            page.locator('#snav a[data-tab="review"]').click()
            page.get_by_role('tab', name='檢舉處理').click()
            expect(page.locator('#carpool-reports-mount')).to_contain_text('拼船檢舉')
            expect(page.locator('#carpool-reports-mount')).to_contain_text('訂金說明不清楚')
            page.locator('#carpool-reports-mount table').get_by_role('button', name='已處理').click()
            page.locator('#dyes').click()
            page.wait_for_timeout(150)
            expect(page.locator('#carpool-reports-mount')).to_contain_text('冇未處理嘅拼船檢舉')
            assert state['cp_reports'][0]['status'] == 'resolved'

            browser.close()
    finally:
        server.shutdown()

    # Ignore stubbed image/favicon noise only if none; fail on any real console/page errors
    assert not errors, f'Browser errors found: {errors}'
    print('admin-v3-dashboard.playwright.py passed', len(calls), 'RPC calls')


if __name__ == '__main__':
    main()
