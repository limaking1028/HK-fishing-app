"""End-to-end Playwright test for admin certified boat captain binding & expiry management."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]


class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, *_):
        return


MOCK_SDK = """
window.__capTest = {
  users: [
    { id: '11111111-1111-4111-8111-111111111111', display_name: '阿明船長', email: 'captain.ming@fishport.test' },
    { id: '22222222-2222-4222-8222-222222222222', display_name: '西貢強哥', email: 'keung@fishport.test' },
  ],
  rows: [
    {
      id: 'boat-row-1',
      type: 'boat',
      name: '西貢阿明艇釣',
      region: '西貢',
      address: '',
      hours: '07:00-17:00',
      whatsapp: '85291234567',
      tags: [],
      photo_url: null,
      offer_text: '🚤 船隻\\n30呎快艇\\n\\n💰 收費\\n$450/位\\n\\n📍 上落船地點\\n西貢公眾碼頭\\n\\n🗺️ 釣點\\n西貢海域',
      departure: '西貢公眾碼頭',
      methods: ['艇釣'],
      is_active: true,
      updated_at: '2026-12-20T00:00:00Z',
      owner_user_id: null,
      carpool_verified_until: null,
      facebook_url: null,
      instagram_url: null,
      price_from: 450,
      departure_pier: '西貢公眾碼頭',
      trip_types: [],
      capacity: 6,
      specialties: [],
    },
    {
      id: 'boat-row-expired',
      type: 'boat',
      name: '屯門舊船家',
      region: '屯門',
      address: '',
      hours: '',
      whatsapp: '85298887777',
      tags: [],
      photo_url: null,
      offer_text: '🚤 船隻\\n細艇\\n\\n💰 收費\\n$350/位\\n\\n📍 上落船地點\\n屯門三聖\\n\\n🗺️ 釣點\\n屯門海域',
      departure: '屯門三聖',
      methods: [],
      is_active: true,
      updated_at: '2026-12-10T00:00:00Z',
      owner_user_id: '22222222-2222-4222-8222-222222222222',
      carpool_verified_until: '2025-01-01T23:59:59+08:00',
      facebook_url: null,
      instagram_url: null,
      price_from: 350,
      departure_pier: '屯門三聖',
      trip_types: [],
      capacity: 4,
      specialties: [],
    },
    {
      id: 'shop-row-1',
      type: 'shop',
      name: '旺角釣具店',
      region: '九龍',
      address: '旺角',
      hours: '10:00-21:00',
      whatsapp: '85293334444',
      tags: [],
      photo_url: null,
      offer_text: '各類釣具',
      departure: '',
      methods: [],
      is_active: true,
      updated_at: '2026-12-15T00:00:00Z',
      owner_user_id: null,
      carpool_verified_until: null,
      facebook_url: null,
      instagram_url: null,
      price_from: null,
      departure_pier: null,
      trip_types: [],
      capacity: null,
      specialties: [],
    }
  ],
  lastPayload: null,
};

window.supabase = {
  createClient: () => ({
    auth: {
      getSession: async () => ({ data: { session: { user: { id: 'admin-1', email: 'admin@fishport.test' } } } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
      signOut: async () => ({}),
    },
    rpc: async (name, args) => {
      if (name === 'is_admin') return { data: true, error: null };
      if (name === 'admin_badges') return { data: { pending_reviews: 0, new_feedback: 0 }, error: null };
      if (name === 'admin_users') {
        const q = String(args?.p_search || '').trim().toLowerCase();
        const found = window.__capTest.users.filter(u =>
          !q || u.email.toLowerCase().includes(q) || u.display_name.toLowerCase().includes(q)
        );
        return { data: found, error: null };
      }
      return { data: [], error: null };
    },
    from(table) {
      if (table !== 'merchants') throw new Error('Unexpected table: ' + table);
      let isUpdate = false;
      let payload = null;
      const filters = {};
      const q = {
        select: () => q,
        order: () => q,
        range: async (start, end) => ({ data: structuredClone(window.__capTest.rows.slice(start, end + 1)), error: null }),
        eq: (k, v) => { filters[k] = v; return q; },
        insert: data => { payload = data; return q; },
        update: data => { isUpdate = true; payload = data; return q; },
        async single() {
          window.__capTest.lastPayload = structuredClone(payload);
          if (!isUpdate) {
            window.__capTest.rows.push({ updated_at: '2026-12-28T10:00:00Z', ...payload });
            return { data: { id: payload.id }, error: null, status: 201 };
          }
          const row = window.__capTest.rows.find(r => Object.entries(filters).every(([k, v]) => r[k] === v));
          if (!row) return { error: { code: 'PGRST116' }, status: 406 };
          Object.assign(row, payload, { updated_at: new Date(Date.parse(row.updated_at) + 1000).toISOString() });
          return { data: { id: row.id }, error: null, status: 200 };
        },
      };
      return q;
    },
  }),
};
"""


def run():
    server = ThreadingHTTPServer(('127.0.0.1', 0), partial(QuietHandler, directory=str(ROOT)))
    origin = f'http://127.0.0.1:{server.server_port}'
    Thread(target=server.serve_forever, daemon=True).start()
    try:
        with sync_playwright() as p:
            b = p.chromium.launch()
            try:
                page = b.new_page(viewport={'width': 1280, 'height': 900}, service_workers='block')
                errs = []
                page.on('pageerror', lambda e: errs.append(str(e)))
                page.route('**/*', lambda r: (
                    r.fulfill(content_type='application/javascript', body=MOCK_SDK)
                    if '@supabase/supabase-js' in r.request.url
                    else (r.continue_() if r.request.url.startswith(origin + '/') else r.abort())
                ))
                page.goto(f'{origin}/admin.html#merchants')

                panel = page.locator('#admin-merchants')
                expect(panel).to_contain_text('認證船家')
                expect(panel).to_contain_text('西貢阿明艇釣')
                expect(panel).to_contain_text('未綁定')
                expect(panel).to_contain_text('西貢強哥')
                expect(panel).to_contain_text('已到期 2025-01-01')
                print('PASS 1: Boat list displays 認證船家 column with 未綁定 and 已到期 statuses')

                # Shop tab should NOT show 認證船家 column
                panel.locator('[data-mer-type="shop"]').click()
                expect(panel).to_contain_text('旺角釣具店')
                expect(panel.locator('th', has_text='認證船家')).to_have_count(0)
                panel.locator('[data-mer-type="boat"]').click()
                print('PASS 2: Shop tab hides 認證船家 column')

                # Edit 西貢阿明艇釣 -> search captain by email -> bind -> +1 個月 -> save
                row_ming = panel.locator('tbody tr', has_text='西貢阿明艇釣')
                row_ming.locator('[data-mer-edit]').click()
                expect(panel).to_contain_text('認證船家權限（拼船直開）')
                panel.locator('#mer-owner-search').fill('captain.ming')
                panel.locator('[data-mer-search-user]').click()
                expect(panel.locator('#mer-owner-results')).to_contain_text('阿明船長')
                panel.locator('[data-mer-pick="0"]').click()
                expect(panel.locator('#mer-owner-current')).to_contain_text('已綁定：阿明船長（captain.ming@fishport.test）')
                panel.locator('[data-mer-preset="1"]').click()
                until_val = panel.locator('#mer-verified-until').input_value()
                assert until_val and len(until_val) == 10, f'Expected YYYY-MM-DD from +1 個月 preset, got {until_val}'
                panel.locator('button[type="submit"]').click()

                expect(panel.locator('tbody tr', has_text='西貢阿明艇釣')).to_contain_text('阿明船長')
                expect(panel.locator('tbody tr', has_text='西貢阿明艇釣')).to_contain_text(f'至 {until_val}')
                saved = page.evaluate('window.__capTest.lastPayload')
                assert saved['owner_user_id'] == '11111111-1111-4111-8111-111111111111', saved
                assert saved['carpool_verified_until'] == f'{until_val}T23:59:59+08:00', saved
                print('PASS 3: Search, bind captain, set +1 month expiry, and save persist cleanly')

                # Edit again -> 設為永久 -> save
                panel.locator('tbody tr', has_text='西貢阿明艇釣').locator('[data-mer-edit]').click()
                panel.locator('[data-mer-preset="0"]').click()
                assert panel.locator('#mer-verified-until').input_value() == ''
                panel.locator('button[type="submit"]').click()
                expect(panel.locator('tbody tr', has_text='西貢阿明艇釣')).to_contain_text('已認證 · 永久')
                saved = page.evaluate('window.__capTest.lastPayload')
                assert saved['carpool_verified_until'] is None, saved
                print('PASS 4: 設為永久 clears expiry date and displays 已認證 · 永久')

                # Edit again -> 解除綁定 -> save
                panel.locator('tbody tr', has_text='西貢阿明艇釣').locator('[data-mer-edit]').click()
                panel.locator('[data-mer-unbind]').click()
                expect(panel.locator('#mer-owner-current')).to_contain_text('尚未綁定用戶帳號')
                panel.locator('button[type="submit"]').click()
                expect(panel.locator('tbody tr', has_text='西貢阿明艇釣')).to_contain_text('未綁定')
                saved = page.evaluate('window.__capTest.lastPayload')
                assert saved['owner_user_id'] is None, saved
                print('PASS 5: 解除綁定 clears owner_user_id and reverts table row to 未綁定')

                assert not errs, f'Page errors: {errs}'
                print('ALL ADMIN CAPTAIN BINDING PLAYWRIGHT CHECKS PASSED!')
            finally:
                b.close()
    finally:
        server.shutdown()


if __name__ == '__main__':
    run()
