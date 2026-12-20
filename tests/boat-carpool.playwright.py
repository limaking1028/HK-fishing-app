"""Offline Playwright acceptance test for FishPort boat/angler carpool MVP.

Verifies:
1. Option A 4-tab layout ('動態', '故事', '排行', '拼船') at 360x740 & 390x844
   (single horizontal row, no text wrapping, no horizontal overflow).
2. All 6 card fields, filters (type + region), pending dot, and both light/dark glass.
3. End-to-end flows: apply -> withdraw, host confirm (mutually reveals WhatsApp) -> remove,
   host adjust seats / manual full, create trip (angler & boat_direct), report trip.
4. Global notification bell formatting and deep-linking to '拼船' ('我的' filter).
5. Boat detail page integration ('近期拼船團' + '搵人夾呢位船家嘅船' prefill flow).
"""
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
import runpy
from threading import Thread

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[1]
P2 = runpy.run_path(str(Path(__file__).with_name('ui-p2.playwright.py')))

MOCK_SETUP = r"""() => {
  const meId = state.user.id;
  const hostOtherId = 'host-other-0001';
  const applicantOtherId = 'applicant-0002';

  const mockBoats = [
    {
      id: '11111111-1111-4111-8111-111111111111',
      type: 'boat',
      name: '西貢阿明艇釣',
      region: '西貢',
      district: '西貢市',
      departure_pier: '西貢公眾碼頭',
      methods: ['艇釣沉底', '夜釣墨魚'],
      capacity: 6,
      price_from: 450,
      price_unit: '位',
      phone: '91234567',
      whatsapp: '91234567',
      description: '老牌西貢艇家，熟位有活蝦。',
      is_active: true,
      status: 'active',
      verified: true
    }
  ];

  let trips = [
    {
      id: 'aaaa1111-1111-4111-8111-111111111111',
      kind: 'boat_direct',
      booking_mode: 'in_app',
      trip_date: '2026-12-26',
      time_range: '07:00–16:00',
      departure_at: '2026-12-26T07:00:00+08:00',
      region: '西貢',
      pier: '西貢公眾碼頭',
      method: '艇釣沉底',
      price_per_person: 450,
      price_note: '包生蝦冰水',
      total_seats: 6,
      external_booked_seats: 2,
      notes: '新手歡迎，碼頭集合。',
      status: 'open',
      cancel_reason: '',
      merchant_id: mockBoats[0].id,
      merchant_name: mockBoats[0].name,
      host_id: hostOtherId,
      host_name: '阿明船家',
      host_whatsapp: '85291234567',
      created_at: new Date().toISOString()
    },
    {
      id: 'bbbb2222-2222-4222-8222-222222222222',
      kind: 'angler_share',
      booking_mode: 'in_app',
      trip_date: '2026-12-27',
      time_range: '08:00–13:00',
      departure_at: '2026-12-27T08:00:00+08:00',
      region: '屯門',
      pier: '屯門三聖碼頭',
      method: '磯釣',
      price_per_person: 320,
      price_note: '均分艇費',
      total_seats: 5,
      external_booked_seats: 2,
      notes: '朋友臨時甩底，搵 2 位夾船。',
      status: 'open',
      cancel_reason: '',
      merchant_id: null,
      merchant_name: null,
      host_id: meId,
      host_name: state.user.name || '測試釣友',
      host_whatsapp: '85298887777',
      created_at: new Date().toISOString()
    }
  ];

  let bookings = [
    {
      id: 'bk-pending-0001',
      carpool_id: 'bbbb2222-2222-4222-8222-222222222222',
      applicant_id: applicantOtherId,
      applicant_name: '阿強釣友',
      seats: 2,
      status: 'pending',
      note: '自備磯竿，準時到',
      whatsapp: '85296665555',
      created_at: new Date().toISOString()
    }
  ];

  let notifications = [
    {
      id: 'n-cp-1',
      kind: 'carpool_request',
      carpool_id: 'bbbb2222-2222-4222-8222-222222222222',
      carpool_meta: '12/27 屯門三聖碼頭（2 位）',
      actor_name: '阿強釣友',
      body: null,
      created_at: new Date().toISOString(),
      read: false
    },
    {
      id: 'n-cp-2',
      kind: 'carpool_confirmed',
      carpool_id: 'aaaa1111-1111-4111-8111-111111111111',
      carpool_meta: '12/26 西貢公眾碼頭',
      actor_name: '阿明船家',
      body: null,
      created_at: new Date().toISOString(),
      read: false
    }
  ];

  window.__carpoolTest = { reports: [], created: [], trips, bookings };

  function enrichTrip(t) {
    const tBookings = bookings.filter(b => b.carpool_id === t.id);
    const confirmedSeats = tBookings.filter(b => b.status === 'confirmed').reduce((s, b) => s + b.seats, 0);
    const pendingCount = tBookings.filter(b => b.status === 'pending').length;
    const bookedSeats = Math.min(t.total_seats, t.external_booked_seats + confirmedSeats);
    const remainingSeats = Math.max(0, t.total_seats - (t.external_booked_seats + confirmedSeats));
    const canManage = Boolean(state.isAdmin || t.host_id === meId);
    const myBk = tBookings.find(b => b.applicant_id === meId && (b.status === 'confirmed' || b.status === 'pending'))
      || tBookings.find(b => b.applicant_id === meId) || null;
    const revealHostWa = t.booking_mode === 'whatsapp_direct' || canManage || myBk?.status === 'confirmed';
    return {
      ...t,
      confirmed_seats: confirmedSeats,
      booked_seats: bookedSeats,
      remaining_seats: remainingSeats,
      is_host: t.host_id === meId,
      can_manage: canManage,
      pending_count: canManage ? pendingCount : 0,
      my_booking: myBk ? { id: myBk.id, seats: myBk.seats, status: myBk.status, note: myBk.note, created_at: myBk.created_at } : null,
      host_whatsapp: revealHostWa ? t.host_whatsapp : null
    };
  }

  // Override merchants loader for boat detail integration test
  const origFrom = sb.from.bind(sb);
  sb.from = (table) => {
    if (table === 'merchants') {
      const chain = {
        select() { return chain; },
        eq() { return chain; },
        order() { return chain; },
        limit() { return chain; },
        range() { return chain; },
        then(resolve) { return Promise.resolve({ data: mockBoats, error: null }).then(resolve); }
      };
      return chain;
    }
    return origFrom(table);
  };

  const origRpc = sb.rpc.bind(sb);
  sb.rpc = async (name, args = {}) => {
    if (name === 'community_notification_count') {
      return { data: notifications.filter(n => !n.read).length, error: null };
    }
    if (name === 'community_notifications') {
      return { data: notifications.slice(), error: null };
    }
    if (name === 'community_notifications_read') {
      notifications.forEach(n => { n.read = true; });
      return { data: null, error: null };
    }
    if (name === 'community_feed' || name === 'community_stories') {
      return { data: [], error: null };
    }
    if (name === 'carpool_my_merchant_boats') {
      return { data: state.isAdmin ? mockBoats : [], error: null };
    }
    if (name === 'carpool_list') {
      let rows = trips.map(enrichTrip);
      if (args.p_kind) rows = rows.filter(r => r.kind === args.p_kind);
      if (args.p_region) rows = rows.filter(r => r.region === args.p_region);
      if (args.p_merchant_id) rows = rows.filter(r => r.merchant_id === args.p_merchant_id);
      if (args.p_mine) rows = rows.filter(r => r.is_host || r.my_booking);
      else rows = rows.filter(r => r.status === 'open' || r.status === 'full');
      return { data: rows, error: null };
    }
    if (name === 'carpool_detail') {
      const t = trips.find(x => x.id === args.p_id);
      if (!t) return { data: null, error: null };
      const e = enrichTrip(t);
      const bks = bookings.filter(b => b.carpool_id === t.id).map(b => ({
        id: b.id,
        applicant_id: b.applicant_id,
        applicant_name: b.applicant_name,
        seats: b.seats,
        status: b.status,
        note: b.note,
        created_at: b.created_at,
        whatsapp: b.status === 'confirmed' ? b.whatsapp : null
      }));
      return { data: { ...e, bookings: bks }, error: null };
    }
    if (name === 'carpool_apply') {
      const bk = {
        id: 'bk-me-' + Date.now(),
        carpool_id: args.p_carpool_id,
        applicant_id: meId,
        applicant_name: state.user.name || '測試釣友',
        seats: args.p_seats,
        status: 'pending',
        note: args.p_note || '',
        whatsapp: args.p_whatsapp,
        created_at: new Date().toISOString()
      };
      bookings.push(bk);
      return { data: bk.id, error: null };
    }
    if (name === 'carpool_withdraw') {
      const bk = bookings.find(b => b.id === args.p_booking_id);
      if (bk) bk.status = 'cancelled';
      return { data: { status: 'cancelled' }, error: null };
    }
    if (name === 'carpool_respond') {
      const bk = bookings.find(b => b.id === args.p_booking_id);
      const t = bk ? trips.find(x => x.id === bk.carpool_id) : null;
      if (bk && args.p_action === 'confirm') bk.status = 'confirmed';
      if (bk && args.p_action === 'decline') bk.status = 'declined';
      if (bk && args.p_action === 'remove') bk.status = 'cancelled';
      if (t) {
        const e = enrichTrip(t);
        t.status = e.remaining_seats <= 0 ? 'full' : 'open';
      }
      return { data: { status: bk?.status || 'ok' }, error: null };
    }
    if (name === 'carpool_update_seats') {
      const t = trips.find(x => x.id === args.p_carpool_id);
      if (t) {
        const confirmed = bookings.filter(b => b.carpool_id === t.id && b.status === 'confirmed').reduce((s, b) => s + b.seats, 0);
        if (args.p_manual_full === true) t.external_booked_seats = t.total_seats - confirmed;
        else if (args.p_manual_full === false) t.external_booked_seats = Math.max(0, t.external_booked_seats - 1);
        else if (args.p_external_booked != null) t.external_booked_seats = args.p_external_booked;
        t.status = (t.external_booked_seats + confirmed >= t.total_seats) ? 'full' : 'open';
      }
      return { data: { status: t?.status || 'open' }, error: null };
    }
    if (name === 'carpool_create') {
      const id = 'cccc3333-3333-4333-8333-' + String(Date.now()).slice(-12);
      const newTrip = {
        id,
        kind: args.p_kind || 'angler_share',
        booking_mode: args.p_booking_mode || 'in_app',
        trip_date: args.p_trip_date,
        time_range: args.p_time_range,
        departure_at: args.p_trip_date + 'T07:00:00+08:00',
        region: args.p_region,
        pier: args.p_pier,
        method: args.p_method,
        price_per_person: args.p_price_per_person,
        price_note: args.p_price_note || '',
        total_seats: args.p_total_seats,
        external_booked_seats: args.p_external_booked_seats || 0,
        notes: args.p_notes || '',
        status: 'open',
        cancel_reason: '',
        merchant_id: args.p_merchant_id || null,
        merchant_name: args.p_merchant_id ? mockBoats[0].name : null,
        host_id: meId,
        host_name: state.user.name || '測試釣友',
        host_whatsapp: args.p_whatsapp,
        created_at: new Date().toISOString()
      };
      trips.unshift(newTrip);
      window.__carpoolTest.created.push(newTrip);
      return { data: id, error: null };
    }
    if (name === 'carpool_report') {
      window.__carpoolTest.reports.push(args);
      return { data: 'rep-1', error: null };
    }
    return origRpc(name, args);
  };
}"""


def verify_4_tabs_single_row(page, label):
    tabs = page.locator('#view-community .com-tabs .ui-seg-btn')
    expect(tabs).to_have_count(4)
    expect(tabs).to_have_text(['動態', '故事', '排行', '拼船'])
    metrics = page.evaluate("""() => {
      const wrap = document.querySelector('#view-community .com-tabs');
      const btns = Array.from(wrap.querySelectorAll('.ui-seg-btn'));
      const rects = btns.map(b => {
        const r = b.getBoundingClientRect();
        return {
          text: b.textContent.trim(),
          top: Math.round(r.top),
          height: Math.round(r.height),
          width: Math.round(r.width),
          overflowX: b.scrollWidth > b.clientWidth + 1
        };
      });
      return {
        wrapOverflowX: wrap.scrollWidth > wrap.clientWidth + 1,
        docOverflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
        rects
      };
    }""")
    tops = {r['top'] for r in metrics['rects']}
    assert len(tops) == 1, f"[{label}] Tabs wrapped to multiple rows: {metrics}"
    assert not metrics['wrapOverflowX'], f"[{label}] Tabs container overflowed horizontally: {metrics}"
    assert not metrics['docOverflowX'], f"[{label}] Document overflowed horizontally: {metrics}"
    for r in metrics['rects']:
        assert r['height'] <= 52, f"[{label}] Tab '{r['text']}' wrapped vertically: {r}"
        assert not r['overflowX'], f"[{label}] Tab '{r['text']}' clipped text: {r}"


def run_suite():
    handler = partial(P2['QuietHandler'], directory=str(ROOT))
    server = ThreadingHTTPServer(('127.0.0.1', 0), handler)
    origin = f'http://127.0.0.1:{server.server_port}'
    Thread(target=server.serve_forever, daemon=True).start()

    try:
        with sync_playwright() as p:
            browser = p.chromium.launch()
            try:
                # 1. Narrow screen 360x740 + large font layout check
                for size_label, size in [('360x740', (360, 740)), ('390x844', (390, 844))]:
                    page, check = P2['make_page'](browser, origin, size)
                    page.evaluate(MOCK_SETUP)
                    page.locator('#bottom-nav button[data-view="community"]').click()
                    P2['active_view'](page, 'community')
                    verify_4_tabs_single_row(page, size_label)

                    # Also verify with dark strong glass & enlarged text
                    page.evaluate("""() => {
                      document.documentElement.classList.add('ui-glass-strong');
                      document.documentElement.style.fontSize = '18px';
                    }""")
                    verify_4_tabs_single_row(page, f'{size_label}-dark-lg')
                    page.evaluate("() => { document.documentElement.style.fontSize = ''; }")

                    if size_label == '360x740':
                        page.locator('#view-community .com-tabs [data-id="carpool"]').click()
                        expect(page.locator('.cp-card')).to_have_count(2)
                        overflow_360 = page.evaluate("""() => ({
                          docOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
                          toolbarOverflow: document.querySelector('.cp-toolbar').scrollWidth > document.querySelector('.cp-toolbar').clientWidth + 1
                        })""")
                        assert not overflow_360['docOverflow'], f"360x740 carpool page overflowed: {overflow_360}"

                    if size_label == '390x844':
                        # 2. Switch to Carpool tab & check cards + pending dot
                        carpool_tab = page.locator('#view-community .com-tabs [data-id="carpool"]')
                        carpool_tab.click()
                        cards = page.locator('.cp-card')
                        expect(cards).to_have_count(2)
                        expect(carpool_tab.locator('.cp-tab-dot')).to_be_visible()

                        # Verify 6 key items on boat_direct card
                        boat_card = page.locator('.cp-card[data-cp-id="aaaa1111-1111-4111-8111-111111111111"]')
                        expect(boat_card).to_contain_text('船家直開')
                        expect(boat_card).to_contain_text('12/26')
                        expect(boat_card).to_contain_text('西貢公眾碼頭')
                        expect(boat_card).to_contain_text('艇釣沉底')
                        expect(boat_card).to_contain_text('$450/位')
                        expect(boat_card).to_contain_text('已報 2 / 6 位')
                        expect(boat_card).to_contain_text('仲差 4 位')
                        # Privacy check: WhatsApp must NOT be visible before confirmation
                        expect(boat_card.locator('a[href*="wa.me"]')).to_have_count(0)

                        # 3. Filter check
                        page.locator('button[data-cp-filter="boat_direct"]').click()
                        expect(cards).to_have_count(1)
                        page.locator('button[data-cp-filter="all"]').click()
                        expect(cards).to_have_count(2)
                        page.locator('.cp-region-select').select_option('屯門')
                        expect(cards).to_have_count(1)
                        page.locator('.cp-region-select').select_option('')
                        expect(cards).to_have_count(2)

                        # 4. Angler apply -> pending -> withdraw
                        boat_card.get_by_role('button', name='申請加入（選 1–2 位）').click()
                        dlg = page.locator('#cp-dialog')
                        expect(dlg).to_be_visible()
                        dlg.locator('button[data-seat-opt="2"]').click()
                        dlg.locator('input[name="whatsapp"]').fill('91112222')
                        dlg.locator('input[name="note"]').fill('新手兩位')
                        dlg.get_by_role('button', name='送出申請').click()
                        expect(dlg).not_to_be_visible()
                        expect(boat_card).to_contain_text('待確認（2 位）')

                        page.once('dialog', lambda d: d.accept())
                        boat_card.get_by_role('button', name='撤回申請').click()
                        expect(boat_card.get_by_role('button', name='申請加入（選 1–2 位）')).to_be_visible()

                        # 5. Host manage modal: privacy before confirm -> confirm reveals WhatsApp
                        my_card = page.locator('.cp-card[data-cp-id="bbbb2222-2222-4222-8222-222222222222"]')
                        my_card.locator('button[data-cp-action="manage"]').click()
                        expect(dlg).to_be_visible()
                        expect(dlg).to_contain_text('阿強釣友 · 2 位')
                        expect(dlg.locator('a[href*="wa.me"]')).to_have_count(0)
                        dlg.locator('button[data-bk-act="confirm"]').click()
                        expect(dlg.locator('a[href*="wa.me/85296665555"]')).to_be_visible()
                        dlg.locator('[data-close]').click()
                        expect(my_card).to_contain_text('已報 4 / 5 位')
                        expect(my_card).to_contain_text('仲差 1 位')

                        # 6. Host adjust seats -> one-click full
                        my_card.locator('button[data-cp-action="seats"]').click()
                        expect(dlg).to_be_visible()
                        dlg.locator('button[data-quick-full="1"]').click()
                        expect(dlg).not_to_be_visible()
                        expect(my_card).to_contain_text('已滿員')

                        # 7. Create carpool modal (regular user -> angler_share only)
                        page.locator('button[data-cp-action="open-create"]').click()
                        expect(dlg).to_be_visible()
                        expect(dlg.locator('button[data-kind-opt="boat_direct"]')).to_have_count(0)
                        dlg.locator('input[name="pier"]').fill('白沙灣碼頭')
                        dlg.locator('input[name="price_per_person"]').fill('400')
                        dlg.locator('input[name="whatsapp"]').fill('92223333')
                        dlg.locator('input[name="agree"]').check()
                        dlg.get_by_role('button', name='發佈拼船團').click()
                        expect(dlg).not_to_be_visible()
                        expect(cards).to_have_count(3)
                        expect(page.locator('.cp-list')).to_contain_text('白沙灣碼頭')

                        # 8. Report carpool modal
                        boat_card.locator('button[data-cp-action="report"]').click()
                        expect(dlg).to_be_visible()
                        dlg.locator('select[name="reason"]').select_option('scam')
                        dlg.get_by_role('button', name='送出檢舉').click()
                        expect(dlg).not_to_be_visible()
                        assert page.evaluate('window.__carpoolTest.reports.length') == 1

                        # 9. Notification bell -> carpool notifications -> deep link to mine + highlight
                        bell = page.locator('#header').get_by_role('button', name='通知', exact=True)
                        bell.click()
                        sheet = page.get_by_role('dialog', name='通知')
                        expect(sheet).to_be_visible()
                        expect(sheet).to_contain_text('阿強釣友 申請加入拼船')
                        expect(sheet).to_contain_text('團長已確認你嘅拼船位')
                        sheet.locator('.com-notifications button').first.click()
                        expect(page.locator('button[data-cp-filter="mine"]')).to_have_attribute('aria-pressed', 'true')
                        expect(my_card).to_have_class(
                            'ui-glass-card cp-card is-full cp-highlight'
                        )

                        # 10. Boat detail page integration -> prefill create modal
                        page.evaluate("() => { state.isAdmin = true; switchView('shops'); }")
                        P2['active_view'](page, 'shops')
                        page.locator('[data-mer-type="boat"]').click()
                        expect(page.locator('.mer-card')).to_contain_text('西貢阿明艇釣')
                        page.locator('.mer-card button[data-mer-id]').first.click()
                        mer_sec = page.locator('.mer-carpool-section')
                        expect(mer_sec).to_be_visible()
                        expect(mer_sec).to_contain_text('近期拼船團')
                        expect(mer_sec).to_contain_text('艇釣沉底')
                        mer_sec.get_by_role('button', name='搵人夾呢位船家嘅船').click()

                        P2['active_view'](page, 'community')
                        expect(page.locator('#view-community .com-tabs [data-id="carpool"]')).to_have_attribute('aria-pressed', 'true')
                        expect(dlg).to_be_visible()
                        expect(dlg.locator('input[name="pier"]')).to_have_value('西貢公眾碼頭')
                        expect(dlg.locator('input[name="price_per_person"]')).to_have_value('450')
                        expect(dlg.locator('button[data-kind-opt="boat_direct"]')).to_have_class('filter-chip active')

                    assert not check['errors'] and not check['supabase'], check
                    page.close()
            finally:
                browser.close()
    finally:
        server.shutdown()
    print('ALL BOAT CARPOOL PLAYWRIGHT CHECKS PASSED!')


if __name__ == '__main__':
    run_suite()
