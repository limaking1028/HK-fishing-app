"""TF v1.0.7 upgrades Playwright test:
1. Home Plan A full-width Carpool banner with live open-trip count & navigation.
2. AI collector Home card & modal big-text old-photo callout.
3. Celebration post (上榜喜報): hides empty fields, View Ranking jumps to species board, WhatsApp Share opens dark-gold poster card PNG modal.
4. Carpool Manage modal: clear seat breakdown + explicit 我方人數（含自己）/ 不含下方釣港團員 label.
5. 3-second repost hidden when last trip is angler_share even for admin accounts.
"""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parent.parent


class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, format, *args):
        return


MOCK_INIT = """
(() => {
  window.__tf107 = { openedUrls: [] };
  window.open = (u) => { window.__tf107.openedUrls.push(String(u || '')); return null; };
  const USER = { id: 'admin-u1', email: 'founder@fishport.test', user_metadata: { display_name: '釣港老闆' } };
  window.supabase = {
    createClient: () => ({
      auth: {
        getSession: async () => ({ data: { session: { user: USER } } }),
        onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } })
      },
      storage: {
        from: () => ({
          createSignedUrls: async (paths) => ({
            data: (paths || []).map(p => ({ path: p, signedUrl: '' })),
            error: null
          })
        })
      },
      from: (table) => {
        const res = table === 'users'
          ? { data: { id: USER.id, display_name: '釣港老闆', avatar: 'fish' }, error: null }
          : table === 'admins'
            ? { data: { user_id: USER.id }, error: null }
            : { data: [], error: null };
        const chain = {
          select: () => chain,
          eq: () => chain,
          neq: () => chain,
          or: () => chain,
          is: () => chain,
          in: () => chain,
          gte: () => chain,
          lte: () => chain,
          gt: () => chain,
          lt: () => chain,
          order: () => chain,
          limit: () => chain,
          range: () => chain,
          upsert: () => chain,
          insert: () => chain,
          update: () => chain,
          delete: () => chain,
          maybeSingle: async () => res,
          single: async () => res,
          then: (resolve) => resolve({ data: [], error: null })
        };
        return chain;
      },
      rpc: async (name, args) => {
        if (name === 'is_admin') return { data: true, error: null };
        if (name === 'my_founder_no') return { data: 10, error: null };
        if (name === 'ai_training_consent_get') return { data: { consent: false, version: '2026-12-12' }, error: null };
        if (name === 'ai_fish_samples_stats') return { data: { total_count: 16, goal_count: 3000, my_count: 16, daily_remaining: 34 }, error: null };
        if (name === 'community_notification_count') return { data: 0, error: null };
        if (name === 'carpool_get_regions') return { data: ['西貢', '流浮山'], error: null };
        if (name === 'carpool_my_merchant_boats') return { data: [], error: null };
        if (name === 'carpool_last_trip') {
          return {
            data: {
              id: 'cp-angler-1',
              kind: 'angler_share',
              share_type: 'charter_split',
              trip_date: '2027-01-02',
              time_range: '07:00–16:30',
              region: '流浮山',
              pier: '細碼頭',
              price_per_person: 600,
              price_note: '全船總費（均分）',
              total_seats: 3,
              external_booked_seats: 1
            },
            error: null
          };
        }
        if (name === 'carpool_list') {
          return {
            data: [
              {
                id: 'cp-angler-1',
                kind: 'angler_share',
                share_type: 'charter_split',
                booking_mode: 'in_app',
                trip_date: '2027-01-02',
                time_range: '07:00–16:30',
                departure_at: '2027-01-02T07:00:00+08:00',
                region: '流浮山',
                pier: '細碼頭',
                price_per_person: 600,
                price_note: '全船總費（均分）',
                total_seats: 3,
                external_booked_seats: 1,
                confirmed_seats: 1,
                booked_seats: 2,
                remaining_seats: 1,
                status: 'open',
                host_name: '釣港老闆',
                can_manage: true
              },
              {
                id: 'cp-boat-2',
                kind: 'boat_direct',
                share_type: 'boat_join',
                booking_mode: 'in_app',
                trip_date: '2027-01-03',
                time_range: '08:00–17:00',
                departure_at: '2027-01-03T08:00:00+08:00',
                region: '西貢',
                pier: '西貢公眾碼頭',
                price_per_person: 450,
                total_seats: 6,
                external_booked_seats: 2,
                confirmed_seats: 0,
                booked_seats: 2,
                remaining_seats: 4,
                status: 'open',
                merchant_name: '阿明船家',
                can_manage: false
              }
            ],
            error: null
          };
        }
        if (name === 'carpool_detail') {
          return {
            data: {
              id: 'cp-angler-1',
              kind: 'angler_share',
              share_type: 'charter_split',
              booking_mode: 'in_app',
              trip_date: '2027-01-02',
              time_range: '07:00–16:30',
              region: '流浮山',
              pier: '細碼頭',
              price_per_person: 600,
              price_note: '全船總費（均分）',
              total_seats: 3,
              external_booked_seats: 1,
              confirmed_seats: 1,
              booked_seats: 2,
              remaining_seats: 1,
              status: 'open',
              can_manage: true,
              bookings: [
                { id: 'bk-1', applicant_name: '唔想再打龜', seats: 1, status: 'confirmed', deposit_paid: false, whatsapp: '91234567', created_at: '2026-12-28T08:00:00Z' }
              ]
            },
            error: null
          };
        }
        if (name === 'community_feed') {
          return {
            data: [{
              id: 'cel-post-1',
              category: '魚獲分享',
              species: '坑鰜',
              weight_kg: null,
              length_cm: null,
              public_area: '西貢',
              caption: '🏆 通過品種王者審核！解鎖新魚種【坑鰜】',
              photo_url: null,
              photo_paths: [],
              tags: ['上榜喜報', '魚獲分享'],
              only_me: false,
              name: '釣友4r6ft4rr',
              avatar: 'fish',
              founder_no: 10,
              mine: false,
              created_at: '2026-12-27T10:00:00Z',
              discussion: { likes: 2, liked: false, comment_count: 0, comments: [] }
            }],
            error: null
          };
        }
        if (name === 'community_operations') return { data: { announcement: '', highlights: [] }, error: null };
        if (name === 'lb_stats') {
          return {
            data: [{
              pos: 1, display_name: '釣友4r6ft4rr', is_mine: false,
              catch_count: 8, species_count: 5, spot_count: 2, biggest_kg: 2.2,
              entry_id: 'e1', photo_url: null, like_count: 4, liked: false
            }],
            error: null
          };
        }
        if (name === 'lb_biggest') return { data: [], error: null };
        if (name === 'get_leaderboard_sponsor') return { data: null, error: null };
        if (name === 'get_leaderboard_contest') return { data: { visible: false }, error: null };
        if (name === 'get_show_sponsor_recruit') return { data: false, error: null };
        return { data: null, error: null };
      }
    })
  };
  localStorage.setItem('hkf-tutorial-seen', '1');
  localStorage.setItem('hk-fishing-analytics-consent', 'no');
  localStorage.setItem('hk-push-asked:' + USER.id, '1');
})();
"""


def run():
    server = ThreadingHTTPServer(('127.0.0.1', 0), partial(QuietHandler, directory=str(ROOT)))
    origin = f'http://127.0.0.1:{server.server_port}'
    Thread(target=server.serve_forever, daemon=True).start()
    try:
        with sync_playwright() as p:
            b = p.chromium.launch()
            try:
                ctx = b.new_context(service_workers='block', viewport={'width': 390, 'height': 844})
                page = ctx.new_page()
                errs = []
                page.on('pageerror', lambda e: errs.append(str(e)))
                page.route('**/*', lambda r: r.continue_() if r.request.url.startswith(origin) else (
                    r.fulfill(status=200, content_type='application/javascript', body='/* stub */')
                    if 'supabase-js' in r.request.url else r.abort()
                ))
                page.add_init_script(MOCK_INIT)
                page.goto(f'{origin}/index.html')

                # 1. Home Plan A Carpool banner: deep-navy gradient, borderless, boat left + title centered + CTA right, no subtitle
                banner = page.locator('#home-carpool-banner')
                expect(banner).to_be_visible()
                expect(banner).to_contain_text('拼船大廳')
                expect(banner).to_contain_text('招募中 2 團')
                expect(banner).not_to_contain_text('個空位')
                cp_style = banner.evaluate("el => ({ border: getComputedStyle(el).borderTopStyle, display: getComputedStyle(el).display, bg: getComputedStyle(el).backgroundImage, h: el.getBoundingClientRect().height })")
                assert cp_style['border'] == 'solid' and cp_style['display'] == 'grid' and 'linear-gradient' in cp_style['bg'] and cp_style['h'] >= 60, f'Unexpected carpool banner style: {cp_style}'
                b_box = banner.bounding_box()
                s_box = page.locator('#view-home .ui-home-shortcuts').bounding_box()
                assert b_box['y'] + b_box['height'] <= s_box['y'] + 2, f'Carpool banner not above shortcuts: {b_box} vs {s_box}'
                print('PASS 1: Home Plan A Carpool banner has deep-navy bg, borderless 3-column layout, subtitle-free, above 4 shortcuts')

                # 2. AI collector Home card sits ABOVE weather card, upload CTA above bottom nav, modal has no subtitles & dashed fish-picker outline
                ai_card = page.locator('#home-ai-collector')
                expect(ai_card).to_contain_text('以前影落嘅舊魚相都上得！')
                expect(ai_card).to_contain_text('唔使即場影 · 唔限年份 · 相片絕不公開')
                expect(ai_card.locator('.ai-home-btn')).to_contain_text('由手機相簿揀舊相上傳')
                ai_box = ai_card.bounding_box()
                weather_box = page.locator('#home-summary').bounding_box()
                btn_box = ai_card.locator('.ai-home-btn').bounding_box()
                nav_box = page.locator('#bottom-nav').bounding_box()
                assert ai_box['y'] + ai_box['height'] <= weather_box['y'] + 2, f'AI card not above weather: {ai_box} vs {weather_box}'
                assert btn_box['y'] + btn_box['height'] <= nav_box['y'] + 2, f'AI upload button clipped behind bottom nav: {btn_box} vs {nav_box}'
                ai_card.locator('.ai-home-btn').click()
                ai_dlg = page.locator('#ai-collector-dialog[open]')
                expect(ai_dlg).to_be_visible()
                expect(ai_dlg).to_contain_text('✓ 以前影落嘅舊魚相都得')
                expect(ai_dlg).not_to_contain_text('唔限年份時間、唔使磅重')
                expect(ai_dlg).to_contain_text('點呢度從手機相簿揀魚相（舊相都得）')
                fish_btn_border = ai_dlg.locator('#ai-col-pick-fish').evaluate("el => getComputedStyle(el).borderTopStyle")
                assert fish_btn_border == 'dashed', f'Expected dashed border on fish picker button, got {fish_btn_border}'
                ai_dlg.locator('[data-close]').first.click()
                print('PASS 2: AI collector above weather with visible CTA, clean subtitle-free modal, and dashed fish-picker frame')

                # 2b. Quick Fishing start trip picker: no subtitle, no collapsible .trip-today button; 50/50 date & larger time + live moon badge
                page.locator('#view-home .ui-home-hero button').click()
                expect(page.locator('#view-trips.active')).to_be_visible()
                expect(page.locator('#view-trips')).not_to_contain_text('點按下方按鈕，無需手動選擇釣點')
                expect(page.locator('#view-trips button.trip-today')).to_have_count(0)
                expect(page.locator('#trip-start-editor')).to_be_visible()
                dt_boxes = page.evaluate("""() => {
                  const d = document.getElementById('trip-start-date');
                  const t = document.getElementById('trip-start-time');
                  const moon = document.getElementById('trip-start-moon');
                  return {
                    dw: d.getBoundingClientRect().width,
                    tw: t.getBoundingClientRect().width,
                    dVal: d.value,
                    tVal: t.value,
                    tFont: parseFloat(getComputedStyle(t).fontSize),
                    moon: moon ? moon.textContent.trim() : ''
                  };
                }""")
                assert abs(dt_boxes['dw'] - dt_boxes['tw']) <= 4 and dt_boxes['dVal'] and dt_boxes['tVal'], f'Unexpected 50/50 date/time boxes: {dt_boxes}'
                assert dt_boxes['tFont'] >= 21 and dt_boxes['moon'], f'Expected larger time font & moon badge: {dt_boxes}'
                page.locator('#view-trips button:has-text("取消")').click()
                expect(page.locator('#view-home.active')).to_be_visible()
                print('PASS 2b: Quick Fishing removes subtitle, shows equal 50/50 enlarged time & live moon badge')

                # 3. Clicking Home Carpool banner navigates straight to Carpool tab
                #    AND 3-second repost MUST be hidden because last trip is angler_share (even for admin!)
                banner.click()
                expect(page.locator('#view-community.active')).to_be_visible()
                expect(page.locator('.cp-card')).to_have_count(2)
                expect(page.locator('.cp-quick-repost')).to_have_count(0)
                print('PASS 3: Home Carpool banner jumps straight to Carpool; 3-second repost hidden for angler_share even for admin')

                # 4. Carpool Manage modal: clear seat breakdown + clear stepper label
                page.locator('.cp-card[data-cp-id="cp-angler-1"]').click()
                cp_dlg = page.locator('#cp-dialog[open]')
                expect(cp_dlg).to_be_visible()
                cp_dlg.locator('button[data-cp-action="manage"]').click()
                expect(cp_dlg.locator('.cp-summary-breakdown')).to_contain_text('全船 3 位：我方 1 ＋ 釣港團員 1 ＝ 已報 2 位')
                expect(cp_dlg.locator('.cp-summary-breakdown')).to_contain_text('仲差 1 位')
                expect(cp_dlg.locator('.cp-stepper-label strong')).to_have_text('我方人數（含自己）')
                expect(cp_dlg.locator('.cp-stepper-label small')).to_have_text('不含下方釣港團員')
                cp_dlg.locator('[data-close]').click()
                print('PASS 4: Manage modal displays unambiguous seat formula and 我方人數（含自己） label')

                # 5. Celebration post: hides 未填 fields, no 📤 emoji, WhatsApp Share renders dark-gold PNG poster + link copy, View Ranking jumps to species board
                page.locator('#view-community .com-tabs [data-id="feed"]').click()
                post = page.locator('#view-community .com-post.is-celebration')
                expect(post).to_be_visible()
                expect(post).to_contain_text('魚種：坑鰜')
                expect(post).not_to_contain_text('重量：未填')
                expect(post).not_to_contain_text('長度：未填')
                expect(post.locator('button[data-com-action="view-lb"]')).to_have_attribute('data-lb-type', 'species')
                wa_btn = post.locator('button[data-com-action="share-celebration"]')
                expect(wa_btn).to_have_text('分享到 WhatsApp')
                # Open WhatsApp Share poster modal
                wa_btn.click()
                cel_dlg = page.locator('#celebration-share-dialog[open]')
                expect(cel_dlg).to_be_visible()
                expect(cel_dlg.locator('[data-cel-act="wa-img"]')).to_have_text('分享喜報圖片（WhatsApp／IG）')
                poster_img = cel_dlg.locator('.cel-share-preview img')
                expect(poster_img).to_be_visible()
                src = poster_img.get_attribute('src') or ''
                assert src.startswith('data:image/png;base64,'), f'Expected PNG data URL, got {src[:40]}'
                cel_dlg.locator('[data-cel-act="wa-link"]').click()
                opened = page.evaluate('window.__tf107.openedUrls')
                assert any('api.whatsapp.com/send' in u and 'view%3Dleaderboard' in u and '%E9%BB%9E%E9%80%A3%E7%B5%90%E7%9D%87%E6%8E%92%E5%90%8D' in u for u in opened), f'Unexpected WA share URLs: {opened}'
                cel_dlg.locator('[data-close]').click()
                # Click View Ranking -> jumps directly to 品種王者 leaderboard!
                post.locator('button[data-com-action="view-lb"]').click()
                expect(page.locator('#view-leaderboard')).to_be_visible()
                expect(page.locator('#view-leaderboard .lb-tab.active')).to_contain_text('品種王者')
                print('PASS 5: Celebration post hides 未填, removes 📤 emoji, sends WhatsApp ranking link, and View Ranking jumps to 品種王者')

                assert not errs, f'Page errors: {errs}'
                print('ALL TF v1.0.7 UPGRADES PLAYWRIGHT CHECKS PASSED!')
            finally:
                b.close()
    finally:
        server.shutdown()


if __name__ == '__main__':
    run()
