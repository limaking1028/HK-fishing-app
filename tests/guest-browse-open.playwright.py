"""PR #3 end-to-end Playwright test: open guest browsing + action-gated login + deep-links."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
import sys
from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parent.parent


class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, format, *args):
        return


GUEST_SUPABASE_MOCK = """
(() => {
  window.__guestRpcCalls = [];
  window.supabase = {
    createClient: () => ({
      auth: {
        getSession: async () => ({ data: { session: null } }),
        onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } })
      },
      storage: {
        from: () => ({
          createSignedUrls: async (paths) => ({
            data: (paths || []).map(p => ({ path: p, signedUrl: 'https://example.test/' + p })),
            error: null
          })
        })
      },
      from: (table) => {
        const chain = {
          select: () => chain,
          eq: () => chain,
          order: () => chain,
          limit: () => chain,
          maybeSingle: async () => ({ data: null, error: null }),
          then: (resolve) => resolve({ data: [], error: null })
        };
        return chain;
      },
      rpc: async (name, args) => {
        window.__guestRpcCalls.push({ name, args });
        if (name === 'track_event') return { data: null, error: null };
        if (name === 'ai_fish_samples_stats') return { data: { total: 420, mine: 0, today: 0, goal: 3000, species: {} }, error: null };
        if (name === 'community_feed') {
          return {
            data: [{
              id: '11111111-1111-4111-8111-111111111111',
              category: '魚獲分享',
              species: '黑鱲',
              weight_kg: 1.8,
              public_area: '西貢',
              caption: '今日西貢手絲好咬口！',
              photo_url: null,
              photo_paths: [],
              tags: [],
              only_me: false,
              name: '阿強',
              avatar: 'fish',
              founder_no: 8,
              mine: false,
              created_at: '2026-12-26T08:00:00Z',
              discussion: {
                likes: 12,
                liked: false,
                comment_count: 1,
                comments: [{ id: 'c1', name: '明哥', body: '靚魚！', created_at: '2026-12-26T08:15:00Z', mine: false, can_delete: false }]
              }
            }],
            error: null
          };
        }
        if (name === 'community_operations') {
          return { data: { announcement: '歡迎新釣友！', highlights: [] }, error: null };
        }
        if (name === 'community_comments_page') {
          return { data: [{ id: 'c1', name: '明哥', body: '靚魚！', created_at: '2026-12-26T08:15:00Z', mine: false, can_delete: false }], error: null };
        }
        if (name === 'community_discussion') {
          return { data: { likes: 12, liked: false, comment_count: 1, comments: [{ id: 'c1', name: '明哥', body: '靚魚！', created_at: '2026-12-26T08:15:00Z', mine: false, can_delete: false }] }, error: null };
        }
        if (name === 'community_story_list') {
          return {
            data: [{
              id: '22222222-2222-4222-8222-222222222222',
              title: '冬天西貢磯釣攻略',
              category: '攻略',
              cover_path: null,
              author_nickname: '釣港編輯',
              published_at: '2026-12-25T10:00:00Z',
              is_featured: true,
              issue_no: 1
            }],
            error: null
          };
        }
        if (name === 'community_story') {
          return {
            data: {
              id: '22222222-2222-4222-8222-222222222222',
              title: '冬天西貢磯釣攻略',
              category: '攻略',
              author_nickname: '釣港編輯',
              published_at: '2026-12-25T10:00:00Z',
              body: '北風起，黑鱲最肥美。',
              species: '黑鱲',
              public_area: '西貢',
              method: '磯釣',
              qa: [],
              photos: [],
              discussion: { likes: 5, liked: false, comment_count: 0, comments: [] }
            },
            error: null
          };
        }
        if (name === 'lb_biggest') {
          return {
            data: [{
              pos: 1,
              catch_id: '33333333-3333-4333-8333-333333333333',
              display_name: '龍哥',
              is_mine: false,
              species: '紅鮪',
              species_icon: '🐟',
              weight_kg: 4.5,
              catch_date: '2026-12-20',
              catch_time: '09:30:00',
              pending: false,
              photo_url: null,
              like_count: 9,
              liked: false
            }],
            error: null
          };
        }
        if (name === 'lb_stats') {
          return {
            data: [{
              pos: 1,
              display_name: '龍哥',
              is_mine: false,
              catch_count: 25,
              species_count: 11,
              spot_count: 4,
              biggest_kg: 4.5,
              entry_id: '44444444-4444-4444-8444-444444444444',
              photo_url: null,
              like_count: 7,
              liked: false
            }],
            error: null
          };
        }
        if (name === 'get_leaderboard_sponsor') return { data: null, error: null };
        if (name === 'get_leaderboard_contest') return { data: { visible: true, title: '12月比賽' }, error: null };
        if (name === 'get_show_sponsor_recruit') return { data: false, error: null };
        if (name === 'lb_founder_nos') return { data: {}, error: null };
        if (name === 'carpool_get_regions') return { data: ['西貢', '香港仔'], error: null };
        if (name === 'carpool_verified_boats') return { data: [], error: null };
        if (name === 'carpool_list') {
          return {
            data: [{
              id: '55555555-5555-4555-8555-555555555555',
              kind: 'boat_direct',
              share_type: 'boat_join',
              booking_mode: 'in_app',
              trip_date: '2026-12-30',
              time_range: '07:00–16:00',
              departure_at: '2026-12-30T07:00:00+08:00',
              region: '西貢',
              pier: '西貢公眾碼頭',
              method: '艇釣',
              price_per_person: 450,
              total_seats: 6,
              external_booked_seats: 2,
              confirmed_seats: 1,
              booked_seats: 3,
              remaining_seats: 3,
              status: 'open',
              merchant_id: '66666666-6666-4666-8666-666666666666',
              merchant_name: '西貢阿明艇釣',
              notes: '新手歡迎',
              can_manage: false
            }],
            error: null
          };
        }
        if (name === 'carpool_detail') {
          return {
            data: {
              id: '55555555-5555-4555-8555-555555555555',
              kind: 'boat_direct',
              share_type: 'boat_join',
              booking_mode: 'in_app',
              trip_date: '2026-12-30',
              time_range: '07:00–16:00',
              departure_at: '2026-12-30T07:00:00+08:00',
              region: '西貢',
              pier: '西貢公眾碼頭',
              method: '艇釣',
              price_per_person: 450,
              total_seats: 6,
              external_booked_seats: 2,
              confirmed_seats: 1,
              booked_seats: 3,
              remaining_seats: 3,
              status: 'open',
              merchant_id: '66666666-6666-4666-8666-666666666666',
              merchant_name: '西貢阿明艇釣',
              notes: '新手歡迎',
              can_manage: false,
              bookings: []
            },
            error: null
          };
        }
        return { data: null, error: null };
      }
    })
  };
})();
"""


def make_guest_page(browser, origin):
    ctx = browser.new_context(service_workers='block', viewport={'width': 390, 'height': 844})
    page = ctx.new_page()
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))

    def route(r):
        u = r.request.url
        if u.startswith(origin):
            return r.continue_()
        if 'supabase-js' in u:
            return r.fulfill(status=200, content_type='application/javascript', body='/* mocked */')
        if 'leaflet' in u or 'open-meteo' in u or 'weather.gov.hk' in u or 'supabase.co' in u:
            return r.abort()
        return r.abort()

    page.route('**/*', route)
    page.add_init_script(GUEST_SUPABASE_MOCK)
    return page, errors


def run_suite():
    server = ThreadingHTTPServer(('127.0.0.1', 0), partial(QuietHandler, directory=str(ROOT)))
    origin = f'http://127.0.0.1:{server.server_port}'
    Thread(target=server.serve_forever, daemon=True).start()

    try:
        with sync_playwright() as p:
            browser = p.chromium.launch()
            try:
                # 1. Login screen -> Guest mode -> Full browsing + action-gated login
                page, errors = make_guest_page(browser, origin)
                page.goto(f'{origin}/index.html')
                expect(page.locator('#auth-guest-btn')).to_be_visible()
                assert '免費' not in page.locator('#login-screen').inner_text()
                yg = page.locator('#auth-google-btn').bounding_box()['y']
                yguest = page.locator('#auth-guest-btn').bounding_box()['y']
                yem = page.locator('#auth-email-toggle').bounding_box()['y']
                assert yg < yguest < yem, f'Unexpected login order: {yg}, {yguest}, {yem}'
                print('PASS 1: login screen shows prominent guest browse CTA in Plan A order')

                page.click('#auth-guest-btn')
                expect(page.locator('#view-home.active')).to_be_visible()

                # 2. Home AI collector button -> guest action modal
                page.locator('#home-ai-collector .ai-home-btn').click()
                guest_dlg = page.locator('#guest-action-modal')
                expect(guest_dlg).to_be_visible()
                expect(guest_dlg).to_contain_text('貢獻魚相幫 AI 認魚')
                guest_dlg.locator('[data-guest-cancel]').click()
                expect(guest_dlg).not_to_be_visible()
                print('PASS 2: AI collector CTA opens top-layer guest login prompt and returns cleanly')

                # 3. Home -> 魚類百科 -> 61 species open without login + detail modal
                page.locator('#view-home .ui-entry-tile', has_text='魚類百科').click()
                expect(page.locator('#view-my.active')).to_be_visible()
                expect(page.locator('#view-my .my-account-name')).to_have_text('訪客模式')
                assert page.locator('#view-my .fish-atlas-card').count() >= 55
                page.locator('#view-my .fish-atlas-card').first.click()
                expect(page.locator('#view-my .fish-atlas dialog[open]')).to_be_visible()
                page.locator('#view-my .fish-atlas dialog[open] .fish-detail-close, #view-my .fish-atlas dialog[open] button').first.click()
                # Personal subtabs stay cleanly gated while keeping subtab bar
                page.locator('#view-my .my-sub-tab', has_text='魚獲記錄').click()
                expect(page.locator('#view-my #my-guest-gate .guest-login-prompt')).to_be_visible()
                expect(page.locator('#view-my .my-sub-tab', has_text='魚種圖鑑')).to_be_visible()
                print('PASS 3: guest can browse full 魚類百科 & detail modal while personal subtabs stay gated')

                # 4. Community Feed (guest read + action-gated compose/like/comment)
                page.locator('#bottom-nav button[data-view="community"]').click()
                expect(page.locator('#view-community.active')).to_be_visible()
                expect(page.locator('#view-community')).to_contain_text('歡迎新釣友！')
                expect(page.locator('#view-community')).to_contain_text('今日西貢手絲好咬口！')
                expect(page.locator('#view-community .com-menu')).to_have_count(0)
                page.locator('#view-community .com-compose-entry').click()
                expect(guest_dlg).to_be_visible()
                expect(guest_dlg).to_contain_text('發佈動態')
                guest_dlg.locator('[data-guest-cancel]').click()
                # Like triggers guest login prompt
                page.locator('#view-community button[data-com-action="like"]').first.click()
                expect(guest_dlg).to_be_visible()
                expect(guest_dlg).to_contain_text('讚好動態')
                guest_dlg.locator('[data-guest-cancel]').click()
                # Comments panel opens read-only with login CTA
                page.locator('#view-community button[data-com-action="comment"]').first.click()
                expect(page.locator('.com-community-panel[open]')).to_contain_text('靚魚！')
                expect(page.locator('.com-community-panel[open] .com-guest-comment-cta')).to_be_visible()
                page.locator('.com-community-panel[open] .com-panel-header button').click()
                print('PASS 4: guest can browse 釣港圈動態 & comments; compose/like trigger login modal')

                # 5. Community Stories
                page.locator('#view-community .com-tabs [data-id="stories"]').click()
                expect(page.locator('#view-community')).to_contain_text('冬天西貢磯釣攻略')
                page.locator('#view-community button[data-com-action="story"]').first.click()
                expect(page.locator('#view-community')).to_contain_text('北風起，黑鱲最肥美。')
                expect(page.locator('#view-community .com-guest-comment-cta')).to_be_visible()
                print('PASS 5: guest can browse 釣友故事 list & full article')

                # 6. Leaderboard
                page.locator('#view-community .com-tabs [data-id="leaderboard"]').click()
                expect(page.locator('#view-leaderboard')).to_contain_text('龍哥')
                expect(page.locator('#view-leaderboard .guest-lb-cta')).to_be_visible()
                expect(page.locator('#lb-my-rank')).to_have_count(0)
                page.locator('#view-leaderboard .lb-like').first.click()
                expect(guest_dlg).to_be_visible()
                expect(guest_dlg).to_contain_text('讚好魚獲')
                guest_dlg.locator('[data-guest-cancel]').click()
                print('PASS 6: guest can browse 排行榜 without auth RPCs; like triggers login modal')

                # 7. Carpool Hall + detail dialog + apply triggers top-layer login modal -> opens login screen cleanly
                page.locator('#view-community .com-tabs [data-id="carpool"]').click()
                expect(page.locator('.cp-card')).to_have_count(1)
                expect(page.locator('.cp-card')).to_contain_text('西貢阿明艇釣')
                # Clicking 我的 filter prompts login
                page.locator('button[data-cp-filter="mine"]').click()
                expect(guest_dlg).to_be_visible()
                expect(guest_dlg).to_contain_text('查看你的拼船紀錄')
                guest_dlg.locator('[data-guest-cancel]').click()
                # Open trip detail -> click apply -> guest login modal layers ON TOP of #cp-dialog
                page.locator('.cp-card').first.click()
                expect(page.locator('#cp-dialog[open]')).to_be_visible()
                page.locator('#cp-dialog').get_by_role('button', name='申請加入（選 1–2 位）').click()
                expect(guest_dlg).to_be_visible()
                expect(guest_dlg).to_contain_text('申請加入拼船')
                # Click login -> closes both dialogs and shows login screen
                guest_dlg.locator('[data-guest-login]').click()
                expect(page.locator('#cp-dialog[open]')).to_have_count(0)
                expect(page.locator('#auth-google-btn')).to_be_visible()
                print('PASS 7: guest can browse 拼船大廳 & detail; apply layers login modal cleanly and opens login screen')

                # Verify zero auth-only RPCs called in guest mode
                called = {c['name'] for c in page.evaluate('window.__guestRpcCalls')}
                forbidden = {'lb_my_rank', 'lb_blocked_keys', 'community_notifications', 'community_set_like', 'carpool_apply', 'carpool_create'}
                assert not (called & forbidden), f'Guest called auth-only RPCs: {called & forbidden}'
                assert not errors, f'Unexpected page errors: {errors}'
                print('PASS 8: zero auth-only RPCs and zero page errors in guest mode')
                page.context.close()

                # 8. Deep-link direct guest entry (?view=pokedex & ?view=carpool & ?view=leaderboard)
                for qs, selector, expected_text in [
                    ('?view=pokedex', '#view-my.active .fish-atlas-card', None),
                    ('?view=carpool', '#view-community.active .cp-card', '西貢阿明艇釣'),
                    ('?view=leaderboard', '#view-leaderboard', '龍哥'),
                ]:
                    dl_page, dl_errs = make_guest_page(browser, origin)
                    dl_page.goto(f'{origin}/index.html{qs}')
                    expect(dl_page.locator('#login-screen')).not_to_be_visible()
                    expect(dl_page.locator(selector).first).to_be_visible()
                    if expected_text:
                        expect(dl_page.locator(selector).first).to_contain_text(expected_text)
                    assert not dl_errs, f'Deep-link {qs} page errors: {dl_errs}'
                    dl_page.context.close()
                print('PASS 9: guest deep-links (?view=pokedex / carpool / leaderboard) bypass login screen cleanly')
            finally:
                browser.close()
    finally:
        server.shutdown()

    print('ALL PR #3 GUEST BROWSE PLAYWRIGHT CHECKS PASSED!')


if __name__ == '__main__':
    run_suite()
