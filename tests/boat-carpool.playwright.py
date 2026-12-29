"""Offline Playwright acceptance test for FishPort boat/angler carpool v10.

Verifies:
1. iOS TestFlight yellow banner (data-hkf-env="test" + Dynamic Island safe area) layout:
   #header sits cleanly below banner without overlapping .com-tabs, and
   #global-notification-bell stays vertically inside #header.
2. Option A 4-tab layout ('動態', '故事', '排行', '拼船') at 360x740 & 390x844
   (single horizontal row, no wrapping, no horizontal overflow, light & dark glass).
3. Unified 3-tab carpool bar ('全部拼船', '✓ 認證船家', '我的'):
   - Monthly real-time Top 1/2/3 ranking (24K Gold / Cool Platinum Silver / Deep Burgundy Rose-Copper
     crown SVGs + 第1名/第2名/第3名, with clearly distinct #1 vs #3 palette).
   - Fair anti-spam hall pinning: pins at most 1 earliest open boat_direct trip each for #1 -> #2 -> #3;
     #1's 2nd trip does NOT cut ahead of #2, #3, or an earlier angler_share trip.
   - Full trips (status='full' / remaining_seats=0) are hidden from '全部拼船' and boat detail
     '近期拼船團', while remaining visible in '我的' for hosts/members.
   - Verified boat cards in '全部拼船' show a '船家專頁' button that opens the boat detail page directly.
   - ✓ 認證船家 directory shows BOTH 本月成團 X 次 AND lifetime totals (總成團 Y 次 / 總服務 Z 位釣友),
     while rank 4+ / 0-trip verified boats display green ✓ + 新進駐認證船家.
   - Invite modal includes accurate HK marine law 申請必要條件 (本地船隻運作牌照及第三者風險保險,
     本地船長／遊樂船隻操作人證明書), generous spacing above actions, '聯絡釣港申請' CTA to 85251789279,
     Apple 3.1.1 compliance, and zero emojis.
4. Auto-detected '+ 發起拼船' modal (opaque dialog, no preset chips, no gray hints):
   - Normal angler: dynamic '全船預計費用（HKD）*' for 租艇均分 vs '人均預計費用（HKD）*' for 約船搵腳,
     price_note defaults to '除人數', deduplicated 上船地點, scroll-wheel times -> plain-text 招客文.
   - Single-boat verified captain (non-admin): NO identity toggle, auto-locked boat (.cp-boat-locked).
   - Admin: toggle between 釣友夾船 & ✓ 認證船家 syncs '除人數' default cleanly.
5. Apply modal placeholder cleaned ('例：新手想借竿', no '自備架生'), and template modal guide removed while keeping 複製內容.
6. Captain-only '3 秒照上次開新團' quick repost (hidden for regular anglers, visible for verified captains).
7. Captain manage modal: inline 已有人數 stepper, 收訂模板 with 複製內容 button (no guide text),
   ✓ 接受留位 -> prefilled WhatsApp 收訂, 未收訂 ⇄ ✓ 已收訂 deposit toggle, 通知全團, 複製名單, 一鍵截團.
8. Cancelled host card in '我的': vivid red non-faded 已取消 pill, no duplicate progress label, 隱藏此記錄 button.
9. Color-coded notification cards (.com-nt-avail / .com-nt-danger / .com-nt-warn / .com-nt-info) & deep-linking.
10. Outer boat directory list ('漁具店・船家' -> '船家') sorted by monthly Rank 1->2->3 -> remaining verified -> unverified,
    plus verified-only boat detail page gating with captain stats (.cp-mer-stats), hidden full trips,
    compact non-stretched badge, horizontal '查看' button, 3-line 上船地點 / 價格 / 人數 rows, and captain inquiry flow.
"""
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
import re
import runpy
from threading import Thread
from urllib.parse import unquote

from playwright.sync_api import expect, sync_playwright

EMOJI_RE = re.compile(r'[\U0001F300-\U0001FAFF\u2600-\u26FF\u2700-\u2712\u2714-\u27BF]')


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
      pier: '西貢公眾碼頭',
      methods: ['艇釣沉底', '夜釣墨魚'],
      capacity: 6,
      price_from: 450,
      price_unit: '位',
      phone: '91234567',
      whatsapp: '91234567',
      payment_template: '',
      meeting_note: '',
      description: '老牌西貢艇家，熟位有活蝦。',
      is_active: true,
      status: 'active',
      verified: true
    },
    {
      id: '22222222-2222-4222-8222-222222222222',
      type: 'boat',
      name: '屯門新哥快艇',
      region: '屯門',
      district: '屯門',
      departure_pier: '屯門三聖碼頭',
      pier: '屯門三聖碼頭',
      methods: [],
      capacity: 8,
      price_from: 380,
      price_unit: '位',
      phone: '98881111',
      whatsapp: '98881111',
      payment_template: '',
      meeting_note: '',
      description: '屯門認證船家，本月第 2 名。',
      is_active: true,
      status: 'active',
      verified: true
    },
    {
      id: '44444444-4444-4444-8444-444444444444',
      type: 'boat',
      name: '南丫海龍快艇',
      region: '香港仔／鴨脷洲',
      district: '南區',
      departure_pier: '香港仔海濱碼頭',
      pier: '香港仔海濱碼頭',
      methods: [],
      capacity: 7,
      price_from: 420,
      price_unit: '位',
      phone: '96662222',
      whatsapp: '96662222',
      payment_template: '',
      meeting_note: '',
      description: '南丫外海認證船家，本月第 3 名。',
      is_active: true,
      status: 'active',
      verified: true
    },
    {
      id: '55555555-5555-4555-8555-555555555555',
      type: 'boat',
      name: '香港仔新手艇',
      region: '香港仔／鴨脷洲',
      district: '南區',
      departure_pier: '鴨脷洲公眾碼頭',
      pier: '鴨脷洲公眾碼頭',
      methods: [],
      capacity: 6,
      price_from: 360,
      price_unit: '位',
      phone: '95551111',
      whatsapp: '95551111',
      payment_template: '',
      meeting_note: '',
      description: '新進駐認證船家。',
      is_active: true,
      status: 'active',
      verified: true
    },
    {
      id: '33333333-3333-4333-8333-333333333333',
      type: 'boat',
      name: '呀燊免費黃頁船家',
      region: '青衣',
      district: '青衣',
      departure_pier: '青衣碼頭',
      pier: '青衣碼頭',
      methods: [],
      capacity: 6,
      price_from: 400,
      price_unit: '位',
      phone: '97776666',
      whatsapp: '97776666',
      payment_template: '',
      meeting_note: '',
      description: '免費黃頁未認證船家（唔應顯示拼船區塊）。',
      is_active: true,
      status: 'active',
      verified: false
    }
  ];

  let trips = [
    {
      id: 'aaaa1111-1111-4111-8111-111111111111',
      kind: 'boat_direct',
      share_type: 'boat_join',
      boat_booked_status: 'booked',
      captain_availability: 'unknown',
      captain_availability_note: '',
      booking_mode: 'in_app',
      trip_date: '2026-12-26',
      time_range: '07:00–16:00',
      departure_at: '2026-12-26T07:00:00+08:00',
      region: '西貢',
      pier: '西貢公眾碼頭',
      method: '',
      price_per_person: 450,
      price_note: '包生蝦冰水',
      total_seats: 6,
      external_booked_seats: 2,
      notes: '新手歡迎，碼頭集合。',
      status: 'open',
      cancel_reason: '',
      merchant_id: mockBoats[0].id,
      merchant_name: mockBoats[0].name,
      merchant_payment_template: '',
      merchant_meeting_note: '',
      host_id: hostOtherId,
      host_name: '阿明船家',
      host_whatsapp: '85291234567',
      created_at: new Date().toISOString()
    },
    {
      id: 'aaaa1112-1111-4111-8111-111111111112',
      kind: 'boat_direct',
      share_type: 'boat_join',
      boat_booked_status: 'booked',
      captain_availability: 'unknown',
      captain_availability_note: '',
      booking_mode: 'in_app',
      trip_date: '2026-12-29',
      time_range: '08:00–17:00',
      departure_at: '2026-12-29T08:00:00+08:00',
      region: '西貢',
      pier: '西貢公眾碼頭',
      method: '',
      price_per_person: 450,
      price_note: '包生蝦冰水',
      total_seats: 6,
      external_booked_seats: 1,
      notes: '第 1 名第二團，唔應插隊霸佔置頂位。',
      status: 'open',
      cancel_reason: '',
      merchant_id: mockBoats[0].id,
      merchant_name: mockBoats[0].name,
      merchant_payment_template: '',
      merchant_meeting_note: '',
      host_id: hostOtherId,
      host_name: '阿明船家',
      host_whatsapp: '85291234567',
      created_at: new Date().toISOString()
    },
    {
      id: 'aaaa1113-1111-4111-8111-111111111113',
      kind: 'boat_direct',
      share_type: 'boat_join',
      boat_booked_status: 'booked',
      captain_availability: 'unknown',
      captain_availability_note: '',
      booking_mode: 'in_app',
      trip_date: '2026-12-25',
      time_range: '07:00–16:00',
      departure_at: '2026-12-25T07:00:00+08:00',
      region: '西貢',
      pier: '西貢公眾碼頭',
      method: '',
      price_per_person: 450,
      price_note: '包生蝦冰水',
      total_seats: 6,
      external_booked_seats: 6,
      notes: '已滿員嘅團，唔應出現喺全部拼船或船家專頁近期拼船團。',
      status: 'full',
      cancel_reason: '',
      merchant_id: mockBoats[0].id,
      merchant_name: mockBoats[0].name,
      merchant_payment_template: '',
      merchant_meeting_note: '',
      host_id: hostOtherId,
      host_name: '阿明船家',
      host_whatsapp: '85291234567',
      created_at: new Date().toISOString()
    },
    {
      id: 'eeee5555-5555-4555-8555-555555555555',
      kind: 'boat_direct',
      share_type: 'boat_join',
      boat_booked_status: 'booked',
      captain_availability: 'unknown',
      captain_availability_note: '',
      booking_mode: 'in_app',
      trip_date: '2026-12-30',
      time_range: '07:30–16:30',
      departure_at: '2026-12-30T07:30:00+08:00',
      region: '屯門',
      pier: '屯門三聖碼頭',
      method: '',
      price_per_person: 380,
      price_note: '包冰水',
      total_seats: 8,
      external_booked_seats: 3,
      notes: '第 2 名銀皇冠置頂團。',
      status: 'open',
      cancel_reason: '',
      merchant_id: mockBoats[1].id,
      merchant_name: mockBoats[1].name,
      merchant_payment_template: '',
      merchant_meeting_note: '',
      host_id: hostOtherId,
      host_name: '新哥船家',
      host_whatsapp: '85298881111',
      created_at: new Date().toISOString()
    },
    {
      id: 'ffff6666-6666-4666-8666-666666666666',
      kind: 'boat_direct',
      share_type: 'boat_join',
      boat_booked_status: 'booked',
      captain_availability: 'unknown',
      captain_availability_note: '',
      booking_mode: 'in_app',
      trip_date: '2026-12-31',
      time_range: '08:00–16:00',
      departure_at: '2026-12-31T08:00:00+08:00',
      region: '香港仔／鴨脷洲',
      pier: '香港仔海濱碼頭',
      method: '',
      price_per_person: 420,
      price_note: '包冰水',
      total_seats: 7,
      external_booked_seats: 2,
      notes: '第 3 名銅皇冠置頂團。',
      status: 'open',
      cancel_reason: '',
      merchant_id: mockBoats[2].id,
      merchant_name: mockBoats[2].name,
      merchant_payment_template: '',
      merchant_meeting_note: '',
      host_id: hostOtherId,
      host_name: '海龍船家',
      host_whatsapp: '85296662222',
      created_at: new Date().toISOString()
    },
    {
      id: 'bbbb2222-2222-4222-8222-222222222222',
      kind: 'angler_share',
      share_type: 'charter_split',
      boat_booked_status: 'pending_confirm',
      captain_availability: 'unknown',
      captain_availability_note: '',
      booking_mode: 'in_app',
      trip_date: '2026-12-27',
      time_range: '08:00–13:00',
      departure_at: '2026-12-27T08:00:00+08:00',
      region: '流浮山',
      pier: '流浮山租細艇',
      method: '',
      price_per_person: 320,
      price_note: '均分艇費',
      total_seats: 5,
      external_booked_seats: 2,
      notes: '搵 2–3 位夾艇均分。',
      status: 'open',
      cancel_reason: '',
      merchant_id: null,
      merchant_name: null,
      merchant_payment_template: '',
      merchant_meeting_note: '',
      host_id: meId,
      host_name: state.user.name || '測試釣友',
      host_whatsapp: '85298887777',
      created_at: new Date(Date.now() - 2 * 86400000).toISOString()
    },
    {
      id: 'dddd4444-4444-4444-8444-444444444444',
      kind: 'angler_share',
      share_type: 'charter_split',
      boat_booked_status: 'pending_confirm',
      captain_availability: 'unknown',
      captain_availability_note: '',
      booking_mode: 'in_app',
      trip_date: '2026-12-28',
      time_range: '08:00–13:00',
      departure_at: '2026-12-28T08:00:00+08:00',
      region: '流浮山',
      pier: '流浮山',
      method: '',
      price_per_person: 500,
      price_note: '除人數',
      total_seats: 5,
      external_booked_seats: 2,
      notes: '',
      status: 'cancelled',
      cancel_reason: '風浪過大改期',
      merchant_id: null,
      merchant_name: null,
      merchant_payment_template: '',
      merchant_meeting_note: '',
      host_id: meId,
      host_name: state.user.name || '測試釣友',
      host_whatsapp: '85298887777',
      created_at: new Date(Date.now() - 2 * 86400000).toISOString()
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
      deposit_paid: false,
      deposit_paid_at: null,
      note: '自備架生，準時到',
      whatsapp: '85296665555',
      created_at: new Date().toISOString()
    }
  ];

  let notifications = [
    {
      id: 'n-cp-1',
      kind: 'carpool_request',
      carpool_id: 'bbbb2222-2222-4222-8222-222222222222',
      carpool_meta: '12/27 流浮山租細艇（2 位）',
      actor_name: '阿強釣友',
      body: null,
      created_at: new Date().toISOString(),
      read: false
    },
    {
      id: 'n-cp-2',
      kind: 'carpool_reminder',
      carpool_id: 'aaaa1111-1111-4111-8111-111111111111',
      carpool_meta: '12/26 西貢公眾碼頭：聽朝 06:45 碼頭 3 號梯集合',
      actor_name: '阿明船家',
      body: null,
      created_at: new Date().toISOString(),
      read: false
    },
    {
      id: 'n-cp-3',
      kind: 'carpool_reschedule',
      carpool_id: 'aaaa1111-1111-4111-8111-111111111111',
      carpool_meta: '12/26 西貢公眾碼頭：風浪太大改期再約',
      actor_name: '阿明船家',
      body: null,
      created_at: new Date().toISOString(),
      read: false
    }
  ];

  window.__carpoolTest = {
    reports: [],
    created: [],
    notified: [],
    templates: [],
    captainResponses: [],
    openedUrls: [],
    forceVerifiedCaptain: false,
    trips,
    bookings,
    notifications
  };

  window.open = (url) => {
    window.__carpoolTest.openedUrls.push(String(url || ''));
    return null;
  };

  function enrichTrip(t) {
    const tBookings = bookings.filter(b => b.carpool_id === t.id);
    const confirmedSeats = tBookings.filter(b => b.status === 'confirmed').reduce((s, b) => s + b.seats, 0);
    const depositPaidSeats = tBookings.filter(b => b.status === 'confirmed' && b.deposit_paid).reduce((s, b) => s + b.seats, 0);
    const pendingCount = tBookings.filter(b => b.status === 'pending').length;
    const bookedSeats = Math.min(t.total_seats, t.external_booked_seats + confirmedSeats);
    const remainingSeats = Math.max(0, t.total_seats - (t.external_booked_seats + confirmedSeats));
    const canManage = Boolean(state.isAdmin || t.host_id === meId);
    const myBk = tBookings.find(b => b.applicant_id === meId && (b.status === 'confirmed' || b.status === 'pending'))
      || tBookings.find(b => b.applicant_id === meId) || null;
    const revealHostWa = t.booking_mode === 'whatsapp_direct' || canManage || myBk?.status === 'confirmed';
    const boat = mockBoats.find(m => m.id === t.merchant_id);
    const isTargetCaptain = Boolean(
      t.kind === 'angler_share' && t.merchant_id && boat?.verified
      && (state.isAdmin || window.__carpoolTest.forceVerifiedCaptain)
    );
    return {
      ...t,
      boat_booked_status: t.boat_booked_status || 'booked',
      captain_availability: t.captain_availability || 'unknown',
      captain_availability_note: t.captain_availability_note || '',
      merchant_payment_template: boat?.payment_template || t.merchant_payment_template || '',
      merchant_meeting_note: boat?.meeting_note || t.merchant_meeting_note || '',
      confirmed_seats: confirmedSeats,
      deposit_paid_seats: depositPaidSeats,
      booked_seats: bookedSeats,
      remaining_seats: remainingSeats,
      is_host: t.host_id === meId,
      can_manage: canManage,
      is_target_captain: isTargetCaptain,
      inquiry_host_whatsapp: isTargetCaptain ? t.host_whatsapp : null,
      pending_count: canManage ? pendingCount : 0,
      my_booking: myBk ? {
        id: myBk.id,
        seats: myBk.seats,
        status: myBk.status,
        deposit_paid: Boolean(myBk.deposit_paid),
        note: myBk.note,
        created_at: myBk.created_at
      } : null,
      host_whatsapp: revealHostWa ? t.host_whatsapp : null
    };
  }

  const origFrom = sb.from.bind(sb);
  sb.from = (table) => {
    if (table === 'merchants') {
      const chain = {
        select() { return chain; },
        eq() { return chain; },
        order() { return chain; },
        limit() { return chain; },
        range() { return chain; },
        then(resolve) { return Promise.resolve({ data: [mockBoats[4], mockBoats[3], mockBoats[2], mockBoats[1], mockBoats[0]], error: null }).then(resolve); }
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
      if (state.isAdmin) return { data: mockBoats.filter(b => b.verified), error: null };
      if (window.__carpoolTest.forceVerifiedCaptain) return { data: [mockBoats[0]], error: null };
      return { data: [], error: null };
    }
    if (name === 'carpool_verified_boats') {
      const statsMap = {
        [mockBoats[0].id]: { monthly_completed_trips: 5, monthly_served_anglers: 24, completed_trips: 12, served_anglers: 58 },
        [mockBoats[1].id]: { monthly_completed_trips: 3, monthly_served_anglers: 15, completed_trips: 8, served_anglers: 36 },
        [mockBoats[2].id]: { monthly_completed_trips: 1, monthly_served_anglers: 6, completed_trips: 4, served_anglers: 18 },
        [mockBoats[3].id]: { monthly_completed_trips: 0, monthly_served_anglers: 0, completed_trips: 0, served_anglers: 0 }
      };
      let list = mockBoats.filter(b => b.verified).map(b => {
        const s = statsMap[b.id] || { monthly_completed_trips: 0, monthly_served_anglers: 0, completed_trips: 0, served_anglers: 0 };
        const open = trips.filter(t => t.merchant_id === b.id && t.status === 'open');
        const upcoming = trips.filter(t => t.merchant_id === b.id && (t.status === 'open' || t.status === 'full'));
        const nextDate = upcoming.length ? upcoming.map(t => t.trip_date).sort()[0] : null;
        return {
          id: b.id,
          name: b.name,
          region: b.region,
          pier: b.pier,
          price_from: b.price_from,
          capacity: b.capacity,
          monthly_completed_trips: s.monthly_completed_trips,
          monthly_served_anglers: s.monthly_served_anglers,
          completed_trips: s.completed_trips,
          served_anglers: s.served_anglers,
          open_trips: open.length,
          upcoming_trips: upcoming.length,
          next_trip_date: nextDate
        };
      });
      if (args.p_region) list = list.filter(b => b.region === args.p_region);
      return { data: list, error: null };
    }
    if (name === 'carpool_last_trip') {
      if (window.__carpoolTest.forceVerifiedCaptain) {
        const boatTrip = trips.find(t => t.kind === 'boat_direct');
        return { data: boatTrip ? { ...boatTrip, host_id: meId, whatsapp: boatTrip.host_whatsapp } : null, error: null };
      }
      const mine = trips.find(t => t.host_id === meId && t.status !== 'cancelled');
      return { data: mine ? { ...mine, whatsapp: mine.host_whatsapp } : null, error: null };
    }
    if (name === 'carpool_list') {
      let rows = trips.map(enrichTrip);
      if (args.p_kind) rows = rows.filter(r => r.kind === args.p_kind);
      if (args.p_region) rows = rows.filter(r => r.region === args.p_region);
      if (args.p_merchant_id) rows = rows.filter(r => r.merchant_id === args.p_merchant_id);
      if (args.p_mine) rows = rows.filter(r => r.is_host || r.my_booking);
      else rows = rows.filter(r => r.status === 'open' || r.status === 'full');
      rows.sort((a, b) => {
        const sa = a.status === 'open' ? 0 : 1;
        const sb2 = b.status === 'open' ? 0 : 1;
        if (sa !== sb2) return sa - sb2;
        const ka = a.kind === 'boat_direct' ? 0 : 1;
        const kb = b.kind === 'boat_direct' ? 0 : 1;
        if (ka !== kb) return ka - kb;
        return String(a.departure_at).localeCompare(String(b.departure_at));
      });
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
        deposit_paid: Boolean(b.deposit_paid),
        note: b.note,
        created_at: b.created_at,
        whatsapp: b.status === 'confirmed' ? b.whatsapp : null
      }));
      return { data: { ...e, bookings: bks }, error: null };
    }
    if (name === 'ai_fish_samples_stats') {
      return {
        data: {
          total_count: 342,
          goal_count: 3000,
          my_count: 4,
          daily_limit: 30,
          daily_remaining: 26,
          species_counts: { '青斑': 2, '黃腳鱲': 1, '細鱗': 0 }
        },
        error: null
      };
    }
    if (name === 'ai_fish_samples_submit') {
      const paths = Array.isArray(args.p_storage_paths) ? args.p_storage_paths : [];
      return {
        data: {
          inserted: paths.length,
          total_count: 342 + paths.length,
          my_count: 4 + paths.length,
          daily_remaining: Math.max(0, 26 - paths.length)
        },
        error: null
      };
    }
    if (name === 'carpool_apply') {
      const bk = {
        id: 'bk-me-' + Date.now(),
        carpool_id: args.p_carpool_id,
        applicant_id: meId,
        applicant_name: state.user.name || '測試釣友',
        seats: args.p_seats,
        status: 'pending',
        deposit_paid: false,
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
    if (name === 'carpool_toggle_deposit') {
      const bk = bookings.find(b => b.id === args.p_booking_id);
      if (bk) bk.deposit_paid = Boolean(args.p_paid);
      return { data: { id: args.p_booking_id, deposit_paid: Boolean(args.p_paid) }, error: null };
    }
    if (name === 'carpool_notify_confirmed') {
      window.__carpoolTest.notified.push(args);
      const count = bookings.filter(b => b.carpool_id === args.p_carpool_id && b.status === 'confirmed').length;
      return { data: count, error: null };
    }
    if (name === 'carpool_save_captain_template') {
      window.__carpoolTest.templates.push(args);
      const b = mockBoats.find(m => m.id === args.p_merchant_id);
      if (b) {
        b.payment_template = args.p_payment_template || '';
        b.meeting_note = args.p_meeting_note || '';
      }
      return { data: true, error: null };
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
    if (name === 'carpool_merchant_overview') {
      const boat = mockBoats.find(m => m.id === args.p_merchant_id);
      if (!boat || !boat.verified) {
        return { data: { is_verified: false, trips: [] }, error: null };
      }
      const rows = trips.map(enrichTrip).filter(r => r.merchant_id === boat.id && (r.status === 'open' || r.status === 'full'));
      return { data: { is_verified: true, trips: rows }, error: null };
    }
    if (name === 'carpool_captain_respond_inquiry') {
      const t = trips.find(x => x.id === args.p_carpool_id);
      const boat = t ? mockBoats.find(m => m.id === t.merchant_id) : null;
      if (t) {
        t.captain_availability = args.p_availability;
        t.captain_availability_note = args.p_note || '';
        notifications.unshift({
          id: 'n-status-' + Date.now(),
          kind: 'carpool_boat_status',
          carpool_id: t.id,
          carpool_meta: `${boat?.name || '船家'}（${t.trip_date.slice(5).replace('-', '/')}）：${args.p_availability === 'available' ? '當日有期，可聯絡船家確認留位' : '當日已滿／暫未有船，建議改期'}`,
          actor_name: boat?.name || '船家',
          body: null,
          created_at: new Date().toISOString(),
          read: false
        });
      }
      window.__carpoolTest.captainResponses.push(args);
      return {
        data: {
          availability: args.p_availability,
          merchant_name: boat?.name || '',
          host_whatsapp: args.p_availability === 'available' ? t?.host_whatsapp : null
        },
        error: null
      };
    }
    if (name === 'get_announcement') {
      window.__carpoolTest.announcementCalls = (window.__carpoolTest.announcementCalls || 0) + 1;
      return { data: { id: 99, level: 'info', message: '不應顯示嘅舊頂部橫幅' }, error: null };
    }
    if (name === 'carpool_create') {
      const todayIso = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Hong_Kong' }).format(new Date());
      const maxDateObj = new Date(todayIso + 'T00:00:00Z');
      maxDateObj.setUTCDate(maxDateObj.getUTCDate() + 14);
      const maxIso = maxDateObj.toISOString().slice(0, 10);
      if (!args.p_trip_date || args.p_trip_date < todayIso || args.p_trip_date > maxIso) {
        return { data: null, error: { message: 'CARPOOL_BAD_DATE' } };
      }
      const kind = args.p_kind || 'angler_share';
      const boat = args.p_merchant_id ? mockBoats.find(m => m.id === args.p_merchant_id && m.verified) : null;
      if (kind === 'boat_direct' && boat) {
        const sameDay = trips.some(t => t.kind === 'boat_direct' && t.merchant_id === boat.id && t.trip_date === args.p_trip_date && t.status !== 'cancelled');
        if (sameDay) return { data: null, error: { message: 'CARPOOL_BOAT_DAILY_LIMIT' } };
        const openBoatCount = trips.filter(t => t.kind === 'boat_direct' && t.merchant_id === boat.id && t.status === 'open' && t.trip_date >= todayIso).length;
        if (openBoatCount >= 5) return { data: null, error: { message: 'CARPOOL_BOAT_OPEN_LIMIT' } };
      } else if (kind === 'angler_share' && !state.isAdmin) {
        const hkDate = iso => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Hong_Kong' }).format(new Date(iso));
        const openAnglerCount = trips.filter(t => t.kind === 'angler_share' && t.host_id === meId && t.status === 'open' && t.trip_date >= todayIso).length;
        if (openAnglerCount >= 2) return { data: null, error: { message: 'CARPOOL_OPEN_LIMIT' } };
        const dailyAnglerCount = trips.filter(t => t.kind === 'angler_share' && t.host_id === meId && hkDate(t.created_at) === todayIso).length;
        if (dailyAnglerCount >= 1) return { data: null, error: { message: 'CARPOOL_ANGLER_DAILY_LIMIT' } };
        const curMonth = todayIso.slice(0, 7);
        const monthlyAnglerCount = trips.filter(t => t.kind === 'angler_share' && t.host_id === meId && t.status !== 'cancelled' && hkDate(t.created_at).slice(0, 7) === curMonth).length;
        if (monthlyAnglerCount >= 6) return { data: null, error: { message: 'CARPOOL_ANGLER_MONTHLY_LIMIT' } };
      }
      const id = 'cccc3333-3333-4333-8333-' + String(Date.now() + Math.floor(Math.random() * 1000)).slice(-12);
      const newTrip = {
        id,
        kind,
        share_type: args.p_share_type || 'boat_join',
        boat_booked_status: args.p_boat_booked_status || 'booked',
        captain_availability: 'unknown',
        captain_availability_note: '',
        booking_mode: args.p_booking_mode || 'in_app',
        trip_date: args.p_trip_date,
        time_range: args.p_time_range,
        departure_at: args.p_trip_date + 'T07:00:00+08:00',
        region: args.p_region,
        pier: args.p_pier,
        method: args.p_method || '',
        price_per_person: args.p_price_per_person,
        price_note: args.p_price_note || '',
        total_seats: args.p_total_seats,
        external_booked_seats: args.p_external_booked_seats || 0,
        notes: args.p_notes || '',
        status: 'open',
        cancel_reason: '',
        merchant_id: boat ? boat.id : null,
        merchant_name: boat ? boat.name : null,
        host_id: meId,
        host_name: state.user.name || '測試釣友',
        host_whatsapp: args.p_whatsapp,
        created_at: new Date().toISOString()
      };
      trips.unshift(newTrip);
      window.__carpoolTest.created.push(newTrip);
      if (newTrip.kind === 'angler_share' && boat) {
        notifications.unshift({
          id: 'n-inq-' + Date.now(),
          kind: 'carpool_boat_inquiry',
          carpool_id: id,
          carpool_meta: `${newTrip.trip_date.slice(5).replace('-', '/')} ${newTrip.pier}（目標 ${newTrip.total_seats} 位）`,
          actor_name: newTrip.host_name,
          body: null,
          created_at: new Date().toISOString(),
          read: false
        });
      }
      return { data: id, error: null };
    }
    if (name === 'carpool_report') {
      window.__carpoolTest.reports.push(args);
      return { data: 'rep-1', error: null };
    }
    return origRpc(name, args);
  };
}"""


IOS_TEST_BANNER_SIM = r"""() => {
  document.body.setAttribute('data-hkf-env', 'test');
  if (!document.getElementById('hkf-test-banner')) {
    const b = document.createElement('div');
    b.id = 'hkf-test-banner';
    b.textContent = '測試環境';
    document.body.prepend(b);
  }
  if (!document.getElementById('hkf-sim-ios')) {
    const st = document.createElement('style');
    st.id = 'hkf-sim-ios';
    st.textContent = `
      :root { --hkf-device-top: 59px; --hkf-device-left: 0px; --hkf-device-right: 0px; }
      body[data-hkf-env="test"] {
        --hkf-safe-top: var(--hkf-device-top);
        --hkf-banner-height: calc(var(--hkf-safe-top) + 28px);
        padding-top: var(--hkf-banner-height);
      }
      #hkf-test-banner {
        position: fixed; inset: 0 0 auto; height: var(--hkf-banner-height);
        z-index: 2147483647; background: #ffd600; color: #111; pointer-events: none;
      }
      #app > #header,
      html.ui-glass-strong #app:not(:has(> #name-modal:not([hidden]))) > #header {
        top: var(--hkf-banner-height);
        padding-top: calc(12px + var(--hkf-device-top) - var(--hkf-safe-top, 0px));
      }
    `;
    document.head.append(st);
  }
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


def verify_ios_test_header_and_bell(page):
    """Ensure #header never overlaps .com-tabs and bell sits inside #header under iOS test banner."""
    page.evaluate(IOS_TEST_BANNER_SIM)
    page.evaluate("() => { document.getElementById('global-notification-bell').hidden = false; }")
    geo = page.evaluate("""() => {
      const banner = document.getElementById('hkf-test-banner').getBoundingClientRect();
      const header = document.getElementById('header').getBoundingClientRect();
      const bell = document.getElementById('global-notification-bell').getBoundingClientRect();
      const tabs = document.querySelector('#view-community .com-tabs').getBoundingClientRect();
      return {
        bannerBottom: Math.round(banner.bottom),
        headerTop: Math.round(header.top),
        headerBottom: Math.round(header.bottom),
        bellTop: Math.round(bell.top),
        bellBottom: Math.round(bell.bottom),
        tabsTop: Math.round(tabs.top)
      };
    }""")
    assert geo['headerTop'] >= geo['bannerBottom'] - 1, f"Header overlapped test banner: {geo}"
    assert geo['headerBottom'] <= geo['tabsTop'] + 1, f"Header overlapped .com-tabs: {geo}"
    assert geo['bellTop'] >= geo['headerTop'] - 2 and geo['bellBottom'] <= geo['headerBottom'] + 2, \
        f"Notification bell fell outside #header: {geo}"


def run_suite():
    handler = partial(P2['QuietHandler'], directory=str(ROOT))
    server = ThreadingHTTPServer(('127.0.0.1', 0), handler)
    origin = f'http://127.0.0.1:{server.server_port}'
    Thread(target=server.serve_forever, daemon=True).start()

    try:
        with sync_playwright() as p:
            browser = p.chromium.launch()
            try:
                for size_label, size in [('360x740', (360, 740)), ('390x844', (390, 844))]:
                    page, check = P2['make_page'](browser, origin, size)
                    page.evaluate(MOCK_SETUP)
                    page.locator('#bottom-nav button[data-view="community"]').click()
                    P2['active_view'](page, 'community')
                    verify_4_tabs_single_row(page, size_label)

                    page.evaluate("""() => {
                      document.documentElement.classList.add('ui-glass-strong');
                      document.documentElement.style.fontSize = '18px';
                    }""")
                    verify_4_tabs_single_row(page, f'{size_label}-dark-lg')
                    page.evaluate("() => { document.documentElement.style.fontSize = ''; }")

                    if size_label == '360x740':
                        page.locator('#view-community .com-tabs [data-id="carpool"]').click()
                        expect(page.locator('.cp-card')).to_have_count(5)
                        overflow_360 = page.evaluate("""() => ({
                          docOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
                          toolbarOverflow: document.querySelector('.cp-toolbar').scrollWidth > document.querySelector('.cp-toolbar').clientWidth + 1
                        })""")
                        assert not overflow_360['docOverflow'], f"360x740 carpool page overflowed: {overflow_360}"

                    if size_label == '390x844':
                        # 1. iOS TestFlight yellow banner + Dynamic Island header/bell geometry check
                        verify_ios_test_header_and_bell(page)

                        # 2. Switch to Carpool tab & verify unified 3-tab bar + cards + v9 fair Top-3 pinning
                        carpool_tab = page.locator('#view-community .com-tabs [data-id="carpool"]')
                        carpool_tab.click()
                        expect(page.locator('.cp-filters button')).to_have_text(['全部拼船', '✓ 認證船家', '我的'])
                        cards = page.locator('.cp-card')
                        expect(cards).to_have_count(5)
                        expect(carpool_tab.locator('.cp-tab-dot')).to_be_visible()

                        # Verify exact v9 fair anti-spam hall order:
                        # #1 earliest (12/26) -> #2 earliest (12/30) -> #3 earliest (12/31) -> Angler (12/27) -> #1 2nd trip (12/29)
                        hall_ids = page.evaluate("[...document.querySelectorAll('.cp-card')].map(el => el.dataset.cpId)")
                        assert hall_ids == [
                            'aaaa1111-1111-4111-8111-111111111111',
                            'eeee5555-5555-4555-8555-555555555555',
                            'ffff6666-6666-4666-8666-666666666666',
                            'bbbb2222-2222-4222-8222-222222222222',
                            'aaaa1112-1111-4111-8111-111111111112'
                        ], f"Unexpected v9 fair Top-3 pinning order: {hall_ids}"

                        # v12: Unified hall compact cards: boat cards show prominent full boat name on row 2; angler cards hide total pill
                        expect(cards.nth(0)).to_have_class('ui-glass-card cp-card cp-card-compact is-boat-direct')
                        expect(cards.nth(0).locator('.cp-badge-boat.is-crown.is-crown-1')).to_be_visible()
                        expect(cards.nth(0).locator('.cp-badge-boat.is-crown-1 .cp-crown-icon')).to_have_count(1)
                        expect(cards.nth(0).locator('.cp-badge-boat.is-crown-1 .cp-rank-num')).to_have_text('第1名')
                        expect(cards.nth(0).locator('.cp-badge-boat.is-crown-1')).to_contain_text('認證船家')
                        expect(cards.nth(0).locator('.cp-compact-boat-name')).to_have_text('西貢阿明艇釣')
                        boat_name_size = cards.nth(0).locator('.cp-compact-boat-name').evaluate("el => parseFloat(getComputedStyle(el).fontSize)")
                        assert boat_name_size >= 16.5, f"Compact boat name too small ({boat_name_size}px)"
                        expect(cards.nth(0)).not_to_contain_text('船家專用')
                        expect(cards.nth(0)).not_to_contain_text('艇釣沉底')
                        expect(cards.nth(0)).to_contain_text('12/26')
                        expect(cards.nth(0)).to_contain_text('西貢公眾碼頭')
                        expect(cards.nth(0)).to_contain_text('$450/位')
                        expect(cards.nth(0)).to_contain_text('仲差 4 位')
                        expect(cards.nth(0).locator('.cp-progress-wrap')).to_have_count(0)
                        expect(cards.nth(0).locator('.cp-actions')).to_have_count(0)
                        expect(cards.nth(0).locator('.cp-compact-chevron')).to_have_text('›')
                        expect(cards.nth(0).locator('a[href*="wa.me"]')).to_have_count(0)
                        compact_h = cards.nth(0).evaluate("el => Math.round(el.getBoundingClientRect().height)")
                        assert compact_h <= 165, f"Compact boat hall card too tall ({compact_h}px)"

                        expect(cards.nth(1).locator('.cp-badge-boat.is-crown.is-crown-2 .cp-rank-num')).to_have_text('第2名')
                        expect(cards.nth(2).locator('.cp-badge-boat.is-crown.is-crown-3 .cp-rank-num')).to_have_text('第3名')

                        # v10: Rank 1 (obsidian + 24K gold) vs Rank 3 (deep burgundy + rose-copper) must be visually distinct
                        crown_styles = page.evaluate("""() => {
                          const c1 = document.querySelector('.cp-card .cp-badge-boat.is-crown-1');
                          const c3 = document.querySelector('.cp-card .cp-badge-boat.is-crown-3');
                          return {
                            c1Border: c1 ? getComputedStyle(c1).borderColor : '',
                            c3Border: c3 ? getComputedStyle(c3).borderColor : '',
                            c1Bg: c1 ? getComputedStyle(c1).backgroundImage : '',
                            c3Bg: c3 ? getComputedStyle(c3).backgroundImage : '',
                            c1Color: c1 ? getComputedStyle(c1).color : '',
                            c3Color: c3 ? getComputedStyle(c3).color : ''
                          };
                        }""")
                        assert crown_styles['c1Border'] != crown_styles['c3Border'], \
                            f"Rank 1 & Rank 3 borders still look identical: {crown_styles}"
                        assert crown_styles['c1Bg'] != crown_styles['c3Bg'], \
                            f"Rank 1 & Rank 3 backgrounds still look identical: {crown_styles}"
                        assert crown_styles['c1Color'] != crown_styles['c3Color'], \
                            f"Rank 1 & Rank 3 text colors still look identical: {crown_styles}"

                        # v12: Angler charter_split compact card shows ONLY '約 $64/位' (NO '總 $320' pill until tapped)
                        expect(cards.nth(3)).to_contain_text('釣友夾船')
                        expect(cards.nth(3)).to_contain_text('租艇均分')
                        expect(cards.nth(3)).to_contain_text('流浮山')
                        expect(cards.nth(3).locator('.cp-num-per')).to_have_text('約 $64/位')
                        expect(cards.nth(3).locator('.cp-num-total-sub')).to_have_count(0)
                        expect(cards.nth(3)).not_to_contain_text('總 $320')

                        # #1's 2nd trip sits 5th, still displays its gold crown badge
                        expect(cards.nth(4).locator('.cp-badge-boat.is-crown.is-crown-1 .cp-rank-num')).to_have_text('第1名')

                        # Emoji-free check on unified carpool hall (only ✓ allowed)
                        hall_text = page.locator('#view-community .com-body').inner_text()
                        assert not EMOJI_RE.search(hall_text), f"Unexpected emoji in carpool hall: {EMOJI_RE.findall(hall_text)}"

                        # v11: Top announcement banner must not exist or be fetched
                        expect(page.locator('#annBanner')).to_have_count(0)
                        assert not page.evaluate('window.__carpoolTest.announcementCalls'), \
                            "Old get_announcement RPC should no longer be called"

                        # v12: Tapping verified boat compact card opens 拼船詳情 modal ->
                        # high-contrast stacked rows (出發時間 / 上船地點 / 價格 / 備註), NO duplicate top open pill, NO 發起 line
                        dlg = page.locator('#cp-dialog')
                        cards.nth(0).click()
                        expect(dlg).to_be_visible()
                        expect(dlg).to_have_class('ui-glass-card com-dialog cp-dialog is-detail')
                        expect(dlg).to_contain_text('拼船詳情')
                        expect(dlg.locator('.cp-detail-badges .cp-pill-open')).to_have_count(0)
                        expect(dlg.locator('.cp-progress-wrap')).to_have_count(0)
                        expect(dlg.locator('.cp-detail-boat-name')).to_have_text('西貢阿明艇釣')
                        expect(dlg.locator('.cp-detail-rows dt')).to_have_text(['出發時間', '上船地點', '價格', '備註'])
                        expect(dlg.locator('.cp-detail-seats-grid .cp-detail-seat-lbl')).to_have_text(['總人數', '外來人數', '釣港人數', '仲差位數'])
                        expect(dlg.locator('.cp-detail-seats-grid .cp-detail-seat-val')).to_have_text(['6 位', '2 位', '0 位', '4 位'])
                        expect(dlg.locator('.cp-detail-seats-grid .cp-rem-num')).to_have_text('4')
                        expect(dlg).to_contain_text('新手歡迎，碼頭集合。')
                        expect(dlg).not_to_contain_text('發起：')
                        expect(dlg).to_contain_text('不參與任何收費、船隻營運或海事安排')
                        # High-contrast check under ui-glass-strong (dark text on white dialog + amber .cp-rem-num)
                        detail_contrast = dlg.evaluate("""d => {
                          const rgbLum = col => {
                            const m = String(col).match(/\\d+/g);
                            if (!m || m.length < 3) return 255;
                            return 0.299 * +m[0] + 0.587 * +m[1] + 0.114 * +m[2];
                          };
                          const note = d.querySelector('.cp-detail-note');
                          const seatVal = d.querySelector('.cp-detail-seat-val');
                          const remNum = d.querySelector('.cp-detail-seats-grid .cp-rem-num');
                          const dd = d.querySelector('.cp-detail-row dd');
                          return {
                            noteLum: note ? Math.round(rgbLum(getComputedStyle(note).color)) : 999,
                            seatLum: seatVal ? Math.round(rgbLum(getComputedStyle(seatVal).color)) : 999,
                            remColor: remNum ? getComputedStyle(remNum).color : '',
                            seatColor: seatVal ? getComputedStyle(seatVal).color : '',
                            ddSize: dd ? parseFloat(getComputedStyle(dd).fontSize) : 0
                          };
                        }""")
                        assert detail_contrast['noteLum'] <= 90 and detail_contrast['seatLum'] <= 90 and detail_contrast['ddSize'] >= 16, \
                            f"Detail modal text too light or too small on white bg: {detail_contrast}"
                        assert detail_contrast['remColor'] and detail_contrast['remColor'] != detail_contrast['seatColor'], \
                            f"Detail remaining seats number should have distinct accent color: {detail_contrast}"
                        hall_boat_btn = dlg.locator('button[data-cp-action="open-boat-detail"]')
                        expect(hall_boat_btn).to_be_visible()
                        expect(hall_boat_btn).to_have_text('船家專頁')
                        hall_boat_btn.click()
                        P2['active_view'](page, 'shops')
                        mer_sec_preview = page.locator('.mer-carpool-section')
                        expect(mer_sec_preview).to_be_visible()
                        expect(mer_sec_preview.locator('.cp-mer-stats')).to_contain_text('本月成團 5 次')
                        expect(mer_sec_preview.locator('.cp-mer-stats')).to_contain_text('總成團 12 次')
                        expect(mer_sec_preview.locator('.cp-mer-stats')).to_contain_text('總服務 58 位釣友')
                        expect(mer_sec_preview.locator('.cp-mer-list')).not_to_contain_text('已滿員')
                        expect(mer_sec_preview.locator('.cp-mer-item')).to_have_count(2)
                        expect(mer_sec_preview.locator('.cp-mer-facts .cp-rem-num').first).to_be_visible()
                        page.locator('#bottom-nav button[data-view="community"]').click()
                        P2['active_view'](page, 'community')
                        carpool_tab.click()
                        expect(cards).to_have_count(5)

                        # 3. ✓ 認證船家 directory: simplified recruit banner + monthly & total dual stats + 3-tier crowns vs green ✓
                        page.locator('button[data-cp-filter="captains"]').click()
                        recruit = page.locator('.cp-recruit-banner')
                        expect(recruit).to_be_visible()
                        expect(recruit).to_contain_text('船家可申請加入認證名錄')
                        expect(recruit.locator('small')).to_have_count(0)
                        captain_cards = page.locator('.cp-captain-card')
                        expect(captain_cards).to_have_count(4)
                        expect(captain_cards.nth(0)).to_contain_text('西貢阿明艇釣')
                        expect(captain_cards.nth(0).locator('.cp-badge-boat.is-crown-1 .cp-crown-icon')).to_have_count(1)
                        expect(captain_cards.nth(0).locator('.cp-badge-boat.is-crown-1 .cp-rank-num')).to_have_text('第1名')
                        expect(captain_cards.nth(0)).to_contain_text('本月成團 5 次')
                        expect(captain_cards.nth(0)).to_contain_text('總成團 12 次')
                        expect(captain_cards.nth(0)).to_contain_text('總服務 58 位釣友')
                        expect(captain_cards.nth(0).locator('.cp-captain-facts dt')).to_have_text(['上船地點', '價格', '人數'])

                        expect(captain_cards.nth(1)).to_contain_text('屯門新哥快艇')
                        expect(captain_cards.nth(1).locator('.cp-badge-boat.is-crown-2 .cp-rank-num')).to_have_text('第2名')
                        expect(captain_cards.nth(1)).to_contain_text('本月成團 3 次')
                        expect(captain_cards.nth(1)).to_contain_text('總成團 8 次')

                        expect(captain_cards.nth(2)).to_contain_text('南丫海龍快艇')
                        expect(captain_cards.nth(2).locator('.cp-badge-boat.is-crown-3 .cp-rank-num')).to_have_text('第3名')
                        expect(captain_cards.nth(2)).to_contain_text('本月成團 1 次')
                        expect(captain_cards.nth(2)).to_contain_text('總成團 4 次')

                        expect(captain_cards.nth(3)).to_contain_text('香港仔新手艇')
                        expect(captain_cards.nth(3).locator('.cp-badge-boat.is-crown')).to_have_count(0)
                        expect(captain_cards.nth(3).locator('.cp-badge-boat .cp-check-mark')).to_have_text('✓')
                        expect(captain_cards.nth(3)).to_contain_text('新進駐認證船家')
                        expect(captain_cards.nth(3)).not_to_contain_text('0 次')
                        cap_style = page.evaluate("""() => {
                          const title = document.querySelector('.cp-captain-card .cp-date');
                          const row = document.querySelector('.cp-captain-card .cp-captain-facts > div');
                          const dt = document.querySelector('.cp-captain-card .cp-captain-facts dt');
                          const btn = document.querySelector('.cp-captain-card .cp-actions .btn');
                          const badge = document.querySelector('.cp-captain-card .cp-badge-boat');
                          const totalPills = [...document.querySelectorAll('.cp-captain-card .cp-stat-pill:not(.is-monthly):not(.is-new)')];
                          const chk = document.querySelectorAll('.cp-captain-card')[3]?.querySelector('.cp-check-mark');
                          return {
                            title: title ? parseFloat(getComputedStyle(title).fontSize) : 0,
                            titleColor: title ? getComputedStyle(title).color : '',
                            row: row ? parseFloat(getComputedStyle(row).fontSize) : 0,
                            rowColor: row ? getComputedStyle(row).color : '',
                            dtHeight: dt ? Math.round(dt.getBoundingClientRect().height) : 0,
                            btn: btn ? parseFloat(getComputedStyle(btn).fontSize) : 0,
                            badgeBg: badge ? getComputedStyle(badge).backgroundColor : '',
                            pill0Bg: totalPills[0] ? getComputedStyle(totalPills[0]).backgroundColor : '',
                            pill1Bg: totalPills[1] ? getComputedStyle(totalPills[1]).backgroundColor : '',
                            pill0Color: totalPills[0] ? getComputedStyle(totalPills[0]).color : '',
                            pill1Color: totalPills[1] ? getComputedStyle(totalPills[1]).color : '',
                            checkColor: chk ? getComputedStyle(chk).color : ''
                          };
                        }""")
                        assert cap_style['title'] >= 18 and cap_style['row'] >= 14.5 and cap_style['btn'] >= 14.5, \
                            f"Captain card fonts not enlarged: {cap_style}"
                        title_rgb = [int(n) for n in re.findall(r'\d+', cap_style['titleColor'])[:3]]
                        assert cap_style['titleColor'] != cap_style['rowColor'] and len(title_rgb) == 3 and title_rgb[2] > title_rgb[0], \
                            f"Captain name should be highlighted sky-blue (3B), got {cap_style['titleColor']} vs {cap_style['rowColor']}"
                        assert cap_style['dtHeight'] <= 28, f"'上船地點' wrapped to 2 lines: {cap_style}"
                        assert cap_style['pill0Bg'] == cap_style['pill1Bg'] and cap_style['pill0Color'] == cap_style['pill1Color'], \
                            f"Total trips & total served pills should share identical color: {cap_style}"
                        assert cap_style['badgeBg'] != cap_style['pill0Bg'], \
                            f"Verified badge & stat pills should have distinct colors: {cap_style}"
                        chk_rgb = [int(n) for n in re.findall(r'\d+', cap_style['checkColor'])[:3]]
                        assert len(chk_rgb) == 3 and chk_rgb[1] > chk_rgb[0] and chk_rgb[1] > chk_rgb[2], \
                            f"Verified checkmark should be green, got {cap_style['checkColor']}"
                        captains_text = page.locator('#view-community .com-body').inner_text()
                        assert not EMOJI_RE.search(captains_text), f"Unexpected emoji in captain directory: {EMOJI_RE.findall(captains_text)}"

                        # Apple 3.1.1 + v11 simplified captain invite modal (approachable 加入條件, no intimidating marine-law jargon)
                        recruit.get_by_role('button', name='申請認證').click()
                        expect(dlg).to_be_visible()
                        expect(dlg).to_have_class('ui-glass-card com-dialog cp-dialog is-invite')
                        expect(dlg).to_contain_text('申請加入「✓ 認證船家」名錄')
                        expect(dlg.locator('.cp-role-hint')).to_have_count(0)
                        expect(dlg.locator('.cp-hint')).to_have_count(0)
                        req_box = dlg.locator('.cp-invite-req')
                        expect(req_box).to_be_visible()
                        expect(req_box).to_contain_text('加入條件')
                        expect(req_box).to_contain_text('擁有固定出海船隻與出發碼頭')
                        expect(req_box).to_contain_text('合作及免責條款')
                        expect(req_box).not_to_contain_text('第三者風險保險')
                        expect(req_box).not_to_contain_text('遊樂船隻操作人證明書')
                        wa_cta = dlg.locator('a[href*="wa.me/85251789279"]')
                        expect(wa_cta).to_be_visible()
                        expect(wa_cta).to_have_text('聯絡釣港申請')
                        invite_style = page.evaluate("""() => {
                          const li = document.querySelector('#cp-dialog .cp-invite-list li');
                          const title = document.querySelector('#cp-dialog .cp-invite-title');
                          const desc = document.querySelector('#cp-dialog .cp-invite-desc');
                          const a = document.querySelector('#cp-dialog a.btn');
                          const req = document.querySelector('#cp-dialog .cp-invite-req');
                          const actions = document.querySelector('#cp-dialog .com-dialog-actions');
                          const tr = title ? title.getBoundingClientRect() : null;
                          const dr = desc ? desc.getBoundingClientRect() : null;
                          const ar = a ? a.getBoundingClientRect() : null;
                          const rr = req ? req.getBoundingClientRect() : null;
                          const actR = actions ? actions.getBoundingClientRect() : null;
                          return {
                            liBorderLeft: li ? parseFloat(getComputedStyle(li).borderLeftWidth) : -1,
                            titleSize: title ? parseFloat(getComputedStyle(title).fontSize) : 0,
                            titleColor: title ? getComputedStyle(title).color : '',
                            descSize: desc ? parseFloat(getComputedStyle(desc).fontSize) : 0,
                            descBelowTitle: Boolean(tr && dr && dr.top >= tr.bottom - 1),
                            linkUnderline: a ? getComputedStyle(a).textDecorationLine : '',
                            ctaHeight: ar ? Math.round(ar.height) : 0,
                            reqToActionsGap: (rr && actR) ? Math.round(actR.top - rr.bottom) : 0
                          };
                        }""")
                        assert invite_style['liBorderLeft'] == 0, f"Invite list still has left vertical line: {invite_style}"
                        assert invite_style['titleSize'] >= 16.5 and invite_style['descSize'] >= 15, f"Invite fonts too small: {invite_style}"
                        assert invite_style['titleColor'] == 'rgb(14, 116, 144)', f"Invite title color wrong: {invite_style}"
                        assert invite_style['descBelowTitle'], f"Invite description did not wrap to next line: {invite_style}"
                        assert invite_style['linkUnderline'] == 'none', f"Invite CTA link had underline: {invite_style}"
                        assert 36 <= invite_style['ctaHeight'] <= 52, f"Invite CTA wrapped or collapsed: {invite_style}"
                        assert invite_style['reqToActionsGap'] >= 16, f"Invite actions too close to requirement card: {invite_style}"
                        invite_text = dlg.inner_text()
                        assert '每月成團前 3 名' in invite_text, f"Invite copy should mention monthly Top 3: {invite_text}"
                        assert '轉數收訂模板' in invite_text and 'FPS' not in invite_text, f"Invite copy should use 轉數收訂模板: {invite_text}"
                        assert not EMOJI_RE.search(invite_text), f"Unexpected emoji in invite modal: {EMOJI_RE.findall(invite_text)}"
                        for forbidden in ('月費', '年費', '收費方案', '付款', '訂閱', 'Stripe', '信用卡'):
                            assert forbidden not in invite_text, f"Apple 3.1.1 violation in invite modal: {forbidden}"
                        dlg.locator('[data-close]').click()

                        # v13 + v14: ✓ 認證船家 tab shows 4 regions + 其他 filter, hides type filter, and unifies primary/outline button radius
                        reg_sel = page.locator('.cp-region-select')
                        expect(reg_sel).to_be_visible()
                        expect(page.locator('.cp-type-select')).to_be_hidden()
                        expect(reg_sel.locator('option')).to_have_text(['全部地區', '西貢', '流浮山', '大埔', '離島', '其他'])
                        reg_sel.select_option('其他')
                        expect(captain_cards).to_have_count(3)
                        reg_sel.select_option('西貢')
                        expect(captain_cards).to_have_count(1)
                        reg_sel.select_option('')
                        expect(captain_cards).to_have_count(4)
                        cap_btn_radii = captain_cards.nth(0).evaluate("""c => {
                          const p = c.querySelector('button[data-cp-action="filter-captain"]');
                          const o = c.querySelector('button[data-cp-action="open-boat-detail"]');
                          return {
                            primary: p ? getComputedStyle(p).borderRadius : '',
                            outline: o ? getComputedStyle(o).borderRadius : ''
                          };
                        }""")
                        assert cap_btn_radii['primary'] == cap_btn_radii['outline'] == '14px', \
                            f"Captain primary & outline buttons should share 14px radius: {cap_btn_radii}"

                        # Click '睇招募中嘅團' -> jumps to unified hall filtered to that captain + clearable chip
                        captain_cards.nth(0).locator('button[data-cp-action="filter-captain"]').click()
                        expect(page.locator('button[data-cp-filter="all"]')).to_have_attribute('aria-pressed', 'true')
                        expect(page.locator('.cp-active-filter')).to_contain_text('西貢阿明艇釣')
                        page.locator('button[data-cp-action="clear-merchant-filter"]').click()
                        expect(page.locator('.cp-active-filter')).to_have_count(0)
                        expect(cards).to_have_count(5)

                        # v13 + v14: Hall shows trip type filter, 上船地點 prefix, sky-blue date highlight, and enlarged open pill
                        type_sel = page.locator('.cp-type-select')
                        expect(type_sel).to_be_visible()
                        expect(page.locator('.cp-region-select')).to_be_hidden()
                        expect(type_sel.locator('option')).to_have_text(['全部類型', '認證船家', '釣友夾船', '約腳搵船'])
                        expect(cards.nth(0).locator('.cp-compact-loc')).to_contain_text('上船地點：')
                        compact_v14 = cards.nth(0).evaluate("""c => {
                          const pill = c.querySelector('.cp-pill-open');
                          const num = c.querySelector('.cp-pill-open .cp-rem-num');
                          const day = c.querySelector('.cp-compact-date .cp-date-day');
                          const tm = c.querySelector('.cp-compact-date .cp-date-time');
                          return {
                            pillColor: pill ? getComputedStyle(pill).color : '',
                            pillSize: pill ? parseFloat(getComputedStyle(pill).fontSize) : 0,
                            numColor: num ? getComputedStyle(num).color : '',
                            numSize: num ? parseFloat(getComputedStyle(num).fontSize) : 0,
                            dayColor: day ? getComputedStyle(day).color : '',
                            timeColor: tm ? getComputedStyle(tm).color : ''
                          };
                        }""")
                        assert compact_v14['numColor'] and compact_v14['numColor'] != compact_v14['pillColor'], \
                            f"Compact card remaining seats number should have distinct accent color: {compact_v14}"
                        assert compact_v14['pillSize'] >= 14 and compact_v14['numSize'] >= 15.5, \
                            f"Compact card open pill should be enlarged in v14: {compact_v14}"
                        assert compact_v14['dayColor'] and compact_v14['timeColor'] and compact_v14['dayColor'] != compact_v14['timeColor'], \
                            f"Compact card date day should have distinct highlight color from time: {compact_v14}"
                        type_sel.select_option('boat_direct')
                        expect(cards).to_have_count(4)
                        type_sel.select_option('charter_split')
                        expect(cards).to_have_count(1)
                        type_sel.select_option('boat_join')
                        expect(cards).to_have_count(0)
                        type_sel.select_option('')
                        expect(cards).to_have_count(5)

                        # 4. Angler apply via 拼船詳情 modal -> pending -> withdraw (note placeholder + disclaimer)
                        boat_card = page.locator('.cp-card[data-cp-id="aaaa1111-1111-4111-8111-111111111111"]')
                        boat_card.click()
                        expect(dlg).to_have_class('ui-glass-card com-dialog cp-dialog is-detail')
                        dlg.get_by_role('button', name='申請加入（選 1–2 位）').click()
                        expect(dlg).to_be_visible()
                        expect(dlg).to_contain_text('上船地點：')
                        expect(dlg).to_contain_text('24 小時內')
                        expect(dlg).to_contain_text('不參與收費、船隻營運或海事安排')
                        note_ph = dlg.locator('input[name="note"]').get_attribute('placeholder') or ''
                        assert note_ph == '例：新手想借竿' and '自備架生' not in note_ph, f"Apply note placeholder not updated: {note_ph}"
                        expect(dlg.locator('.cp-apply-summary .cp-apply-sum-row')).to_have_count(3)
                        expect(dlg.locator('.cp-apply-summary .cp-rem-num')).to_be_visible()
                        expect(dlg).to_contain_text('備註（限 40 字）')
                        assert '給團長嘅簡短備註' not in dlg.inner_text(), "Legacy long note label still present"
                        dlg.locator('button[data-seat-opt="2"]').click()
                        dlg.locator('input[name="whatsapp"]').fill('91112222')
                        dlg.locator('input[name="note"]').fill('新手兩位')
                        dlg.get_by_role('button', name='送出申請').click()
                        expect(dlg).not_to_be_visible()

                        # Reopen detail modal to verify pending state and withdraw
                        boat_card.click()
                        expect(dlg).to_contain_text('待確認（2 位）')
                        page.once('dialog', lambda d: d.accept())
                        dlg.get_by_role('button', name='撤回申請').click()
                        expect(dlg).not_to_be_visible()
                        boat_card.click()
                        expect(dlg.get_by_role('button', name='申請加入（選 1–2 位）')).to_be_visible()
                        dlg.locator('[data-close]').click()

                        # 5. Host manage modal via compact card detail modal -> verify unified blue total/seats + green per-person -> manage
                        my_card = page.locator('.cp-card[data-cp-id="bbbb2222-2222-4222-8222-222222222222"]')
                        my_card.click()
                        expect(dlg).to_have_class('ui-glass-card com-dialog cp-dialog is-detail')
                        expect(dlg.locator('.cp-num-total')).to_have_text('$320')
                        expect(dlg.locator('.cp-num-seats')).to_have_text('5 位')
                        expect(dlg.locator('.cp-num-per')).to_have_text('每位約 $64')
                        expect(dlg.locator('.cp-detail-badges .cp-pill-open')).to_have_count(0)
                        expect(dlg).not_to_contain_text('發起：')
                        detail_price_colors = dlg.evaluate("""d => {
                          const b1 = d.querySelector('.cp-badge-angler');
                          const b2 = d.querySelector('.cp-badge-sub');
                          const b3 = d.querySelector('.cp-book-tag');
                          const styleOf = el => el ? {
                            bg: getComputedStyle(el).backgroundColor,
                            color: getComputedStyle(el).color,
                            border: getComputedStyle(el).borderColor
                          } : null;
                          return {
                            total: getComputedStyle(d.querySelector('.cp-num-total')).color,
                            seats: getComputedStyle(d.querySelector('.cp-num-seats')).color,
                            per: getComputedStyle(d.querySelector('.cp-num-per')).color,
                            anglerBadge: styleOf(b1),
                            subBadge: styleOf(b2),
                            bookBadge: styleOf(b3)
                          };
                        }""")
                        assert detail_price_colors['total'] == 'rgb(15, 23, 42)' and detail_price_colors['seats'] == 'rgb(15, 23, 42)', \
                            f"v16 detail split total & seats should be charcoal black rgb(15, 23, 42): {detail_price_colors}"
                        assert detail_price_colors['per'] == 'rgb(15, 118, 110)', \
                            f"v16 detail per-person should be FishPort teal rgb(15, 118, 110): {detail_price_colors}"
                        assert detail_price_colors['anglerBadge'] == detail_price_colors['subBadge'] == detail_price_colors['bookBadge'], \
                            f"v16 detail top badges should share unified palette: {detail_price_colors}"

                        dlg.locator('button[data-cp-action="manage"]').click()
                        expect(dlg).to_be_visible()
                        expect(dlg.locator('.cp-stepper-label strong')).to_have_text('我方人數（含自己）')
                        expect(dlg.locator('.cp-stepper-label small')).to_have_text('不含下方釣港團員')
                        expect(dlg).not_to_contain_text('暫時未有已確認嘅 App 團員')
                        expect(dlg).not_to_contain_text('暫時未有待確認申請')
                        # v15: Non-captain (angler_share) manage modal MUST hide '收訂模板' and use .is-3 grid (3 buttons)
                        expect(dlg.locator('button[data-m-util="template"]')).to_have_count(0)
                        expect(dlg.locator('.cp-util-bar')).to_have_class('cp-util-bar is-3')
                        expect(dlg.locator('.cp-util-bar .btn')).to_have_text(['通知全團', '複製名單', '一鍵截團'])
                        util_geo = page.evaluate("""() => {
                          const bar = document.querySelector('#cp-dialog .cp-util-bar');
                          const btns = [...document.querySelectorAll('#cp-dialog .cp-util-bar .btn')];
                          return {
                            display: bar ? getComputedStyle(bar).display : '',
                            minHeight: Math.min(...btns.map(b => b.getBoundingClientRect().height)),
                            fontSize: btns[0] ? parseFloat(getComputedStyle(btns[0]).fontSize) : 0
                          };
                        }""")
                        assert util_geo['display'] == 'grid' and util_geo['minHeight'] >= 44 and util_geo['fontSize'] >= 14.5, \
                            f"Manage buttons not enlarged: {util_geo}"
                        expect(dlg).to_contain_text('阿強釣友 · 2 位')
                        expect(dlg.locator('a[href*="wa.me"]')).to_have_count(0)

                        # 5b. Confirm pending booking -> non-captain prefilled WhatsApp 聯絡 (no deposit wording, includes 上船地點 & split price)
                        dlg.locator('button[data-bk-act="confirm"]').click()
                        expect(dlg).not_to_contain_text('暫時未有待確認申請')
                        wa_link = dlg.locator('a[href*="wa.me/85296665555"]')
                        expect(wa_link).to_be_visible()
                        expect(wa_link).to_have_text('WhatsApp 聯絡')
                        wa_href_decoded = unquote(wa_link.get_attribute('href') or '')
                        assert '確認上船時間及集合細節' in wa_href_decoded, f"Non-captain confirm copy missing meeting details: {wa_href_decoded}"
                        assert '訂金資料' not in wa_href_decoded and '訂金安排' not in wa_href_decoded, \
                            f"Non-captain confirm copy should not ask for deposit: {wa_href_decoded}"
                        assert '日期：' in wa_href_decoded and '上船地點：' in wa_href_decoded, f"WhatsApp confirm copy missing labels: {wa_href_decoded}"
                        assert '全船約 $320（5 位均分，每位約 $64）' in wa_href_decoded and '$640' not in wa_href_decoded, \
                            f"Split-price WhatsApp confirm copy should show split breakdown without multiplying whole-boat price: {wa_href_decoded}"
                        assert not EMOJI_RE.search(wa_href_decoded), f"Emoji found in WhatsApp confirm copy: {wa_href_decoded}"

                        # 5c. Deposit toggle (still usable by host, but non-captain summary bar hides 已收訂 line)
                        dep_btn = dlg.locator('button[data-bk-deposit]')
                        expect(dep_btn).to_have_text('未收訂')
                        dep_btn.click()
                        expect(dep_btn).to_have_text('✓ 已收訂')
                        expect(dlg.locator('.cp-summary-box')).not_to_contain_text('已收訂')

                        # 5d. Bulk notify confirmed members (no pale hint line)
                        dlg.locator('button[data-m-util="notify"]').click()
                        expect(dlg).to_contain_text('通知全部已確認團員')
                        expect(dlg.locator('.cp-role-hint')).to_have_count(0)
                        dlg.locator('button[data-nt-kind="carpool_reschedule"]').click()
                        expect(dlg.locator('#cp-wa-batch-links a[href*="wa.me/85296665555"]')).to_be_visible()
                        dlg.get_by_role('button', name='發送 App 通知').click()
                        expect(dlg).to_contain_text('管理報名名單')
                        assert page.evaluate('window.__carpoolTest.notified.length') == 1

                        # 5e. Copy roster & inline stepper -> full -> reopen -> full
                        # Full trip disappears from '全部拼船' (5 -> 4) and remains visible in '我的' as full card
                        dlg.locator('button[data-m-util="roster"]').click()
                        dlg.locator('button[data-ext-delta="1"]').click()
                        expect(dlg).to_contain_text('全船 5 位：我方 3 ＋ 釣港團員 2 ＝ 已報 5 位')
                        expect(dlg).to_contain_text('已滿員')
                        dlg.locator('button[data-m-util="toggle-full"]').click()
                        expect(dlg).to_contain_text('仲差 1 位')
                        dlg.locator('button[data-m-util="toggle-full"]').click()
                        expect(dlg).to_contain_text('已滿員')
                        dlg.locator('[data-close]').click()
                        expect(my_card).to_have_count(0)
                        expect(cards).to_have_count(4)

                        # Switch to '我的' where full trip stays visible as full card (with direct buttons)
                        page.locator('button[data-cp-filter="mine"]').click()
                        expect(my_card).to_be_visible()
                        expect(my_card).not_to_have_class(re.compile(r'cp-card-compact'))
                        expect(my_card).to_contain_text('已滿員')
                        expect(my_card).to_contain_text('2 位已收訂')

                        # 6. v8/v11/v15 Card 招客文 modal (blank line between every item for WhatsApp readability, zero emojis)
                        my_card.locator('button[data-cp-action="promo"]').click()
                        expect(dlg).to_be_visible()
                        expect(dlg).to_have_class('ui-glass-card com-dialog cp-dialog is-promo')
                        expect(dlg.locator('.cp-role-hint')).to_have_count(0)
                        promo_font = dlg.locator('#cp-promo-preview').evaluate("el => parseFloat(getComputedStyle(el).fontSize)")
                        assert promo_font >= 15, f"Promo preview body font too small: {promo_font}"
                        promo_val = dlg.locator('#cp-promo-preview').inner_text()
                        for label in ('日期：', '上船地點：', '價格：', '人數：', '報名：'):
                            assert label in promo_val, f"Promo text missing label '{label}': {promo_val}"
                        assert '\n\n日期：' in promo_val and '\n\n上船地點：' in promo_val and '\n\n價格：' in promo_val, \
                            f"v15 promo text should separate items with blank lines: {promo_val!r}"
                        assert '流浮山租細艇' in promo_val, f"Promo text missing pier: {promo_val}"
                        assert '全船約 $320（5 位均分，每位約 $64）' in promo_val, \
                            f"Promo split price should include per-person estimate: {promo_val}"
                        assert not EMOJI_RE.search(promo_val), f"Emoji found in promo text: {EMOJI_RE.findall(promo_val)}"
                        wa_share = dlg.locator('a[href*="wa.me/?text="]')
                        expect(wa_share).to_be_visible()
                        wa_underline = wa_share.evaluate("el => getComputedStyle(el).textDecorationLine")
                        assert wa_underline == 'none', f"WhatsApp share button had underline: {wa_underline}"
                        dlg.locator('[data-close]').click()

                        # Return to '全部拼船' (4 open trips remaining)
                        page.locator('button[data-cp-filter="all"]').click()
                        expect(cards).to_have_count(4)

                        # 7. v8/v11 Captain-only '3 秒照上次開新團': hidden for regular angler, visible for verified captain;
                        # enforces 1 trip/day/boat (CARPOOL_BOAT_DAILY_LIMIT) & 14-day max date
                        expect(page.locator('.cp-quick-repost')).to_have_count(0)

                        page.evaluate("() => { window.__carpoolTest.forceVerifiedCaptain = true; }")
                        page.locator('#view-community .com-tabs [data-id="feed"]').click()
                        carpool_tab.click()
                        repost_btn = page.locator('.cp-quick-repost')
                        expect(repost_btn).to_be_visible()
                        expect(repost_btn).to_contain_text('西貢公眾碼頭（西貢）')
                        repost_btn.click()
                        expect(dlg).to_contain_text('3 秒照上次開新團')
                        expect(dlg).to_contain_text('上船地點：西貢公眾碼頭（西貢）')
                        expect(dlg).to_contain_text('免責聲明')
                        expect(dlg.locator('.cp-presets')).to_have_count(0)
                        expect(dlg.locator('[data-date-val]')).to_have_count(0)
                        expect(dlg.locator('.cp-stepper-label strong')).to_have_text('招募人數')
                        expect(dlg.locator('#cp-repost-sub')).to_contain_text('全船 6 位 · 已有')
                        repost_max = dlg.locator('input[name="trip_date"]').get_attribute('data-max')
                        expected_max = page.evaluate("""() => {
                          const d = new Date(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Hong_Kong' }).format(new Date()) + 'T00:00:00Z');
                          d.setUTCDate(d.getUTCDate() + 14);
                          return d.toISOString().slice(0, 10);
                        }""")
                        assert repost_max == expected_max, f"Repost max date should be +14 days ({expected_max}), got {repost_max}"

                        repost_date = dlg.locator('input[name="trip_date"]').input_value()
                        # v15: Verify mini-calendar opens and has exactly 15 enabled days (today..today+14)
                        dlg.locator('.cp-date-trigger').click()
                        expect(dlg.locator('.cp-cal-pop')).to_be_visible()
                        expect(dlg.locator('.cp-cal-day:not(:disabled)')).to_have_count(15)
                        dlg.locator(f'.cp-cal-day[data-cal-iso="{repost_date}"]').click()
                        expect(dlg.locator('.cp-cal-pop')).to_be_hidden()

                        before_recruit = int(dlg.locator('#cp-repost-recruit').inner_text())
                        dlg.locator('[data-step="1"]').click()
                        after_recruit = int(dlg.locator('#cp-repost-recruit').inner_text())
                        assert after_recruit == min(6, before_recruit + 1), f"Recruit stepper did not increment: {before_recruit} -> {after_recruit}"
                        dlg.get_by_role('button', name='立即發佈').click()
                        expect(dlg).to_contain_text('拼船團已發佈')
                        last_created = page.evaluate('window.__carpoolTest.created[window.__carpoolTest.created.length - 1]')
                        assert last_created['external_booked_seats'] == 6 - after_recruit, \
                            f"Expected external_booked_seats={6 - after_recruit}, got {last_created}"
                        dlg.locator('[data-close]').click()
                        expect(cards).to_have_count(5)

                        # v11/v15: Trying to open a 2nd trip for the SAME boat on the SAME date -> CARPOOL_BOAT_DAILY_LIMIT
                        repost_btn.click()
                        dlg.locator('.cp-date-trigger').click()
                        dlg.locator(f'.cp-cal-day[data-cal-iso="{repost_date}"]').click()
                        dlg.get_by_role('button', name='立即發佈').click()
                        expect(dlg.locator('.cp-limit-overlay')).to_be_visible()
                        expect(dlg.locator('.cp-limit-msg')).to_contain_text('此認證船家當日已開團')
                        dlg.locator('.cp-limit-ok').click()
                        expect(dlg.locator('.cp-limit-overlay')).to_have_count(0)
                        dlg.locator('[data-close]').click()

                        # v15: Verified captain manage modal STILL shows '收訂模板' (4-button grid) and saves/copies template cleanly
                        new_boat_card = page.locator(f'.cp-card[data-cp-id="{last_created["id"]}"]')
                        new_boat_card.click()
                        expect(dlg).to_have_class('ui-glass-card com-dialog cp-dialog is-detail')
                        dlg.locator('button[data-cp-action="manage"]').click()
                        expect(dlg).to_contain_text('管理報名名單')
                        expect(dlg.locator('button[data-m-util="template"]')).to_have_count(1)
                        expect(dlg.locator('.cp-util-bar')).not_to_have_class(re.compile(r'is-3'))
                        dlg.locator('button[data-m-util="template"]').click()
                        expect(dlg).to_have_class('ui-glass-card com-dialog cp-dialog is-template')
                        expect(dlg).to_contain_text('設定收訂／集合預設模板')
                        expect(dlg.locator('.cp-tpl-guide')).to_have_count(0)
                        expect(dlg.locator('.cp-label').nth(0)).to_have_text('收訂資料')
                        expect(dlg.locator('.cp-label').nth(1)).to_have_text('上船地點提示')
                        copy_tpl_btn = dlg.locator('[data-cp-copy-tpl]')
                        expect(copy_tpl_btn).to_have_text('複製內容')
                        dlg.locator('textarea[name="payment"]').fill('訂金 $200/位，轉數 91234567（陳生）')
                        dlg.locator('textarea[name="meeting"]').fill('西貢公眾碼頭 3 號梯集合')
                        copy_tpl_btn.click()
                        dlg.get_by_role('button', name='儲存模板').click()
                        expect(dlg).to_contain_text('管理報名名單')
                        dlg.locator('[data-close]').click()

                        # Switch back to regular angler & verify quick repost disappears again
                        page.evaluate("() => { window.__carpoolTest.forceVerifiedCaptain = false; }")
                        page.locator('#view-community .com-tabs [data-id="feed"]').click()
                        carpool_tab.click()
                        expect(page.locator('.cp-quick-repost')).to_have_count(0)

                        # 8. v11/v15 Regular user create modal: auto-calculator (2A charcoal/teal), 3-col seats with auto 仲差,
                        # custom 14-day mini calendar, notes placeholder without 救生衣, strengthened disclaimer
                        page.locator('button[data-cp-action="open-create"]').click()
                        expect(dlg).to_be_visible()
                        expect(dlg.locator('button[data-kind-opt]')).to_have_count(0)
                        expect(dlg.locator('button[data-kind-locked]')).to_have_count(0)
                        expect(dlg.locator('[data-cp-block="boat"]')).not_to_be_visible()
                        expect(dlg.locator('[data-cp-block="boat-seats"]')).not_to_be_visible()
                        expect(dlg.locator('input[name="method"]')).to_have_count(0)
                        expect(dlg.locator('.cp-presets')).to_have_count(0)
                        expect(dlg.locator('.cp-hint')).to_have_count(0)
                        expect(dlg.locator('input[name="price_note"]')).to_have_value('除人數')
                        expect(dlg.locator('#cp-price-label')).to_have_text('全船總費用（HKD）*')
                        expect(dlg.locator('#cp-auto-calc')).to_be_visible()
                        expect(dlg.locator('.cp-check')).to_contain_text('不參與任何收費、船隻營運或海事安排')
                        notes_ph = dlg.locator('textarea[name="notes"]').get_attribute('placeholder') or ''
                        assert '救生衣' not in notes_ph and '暈浪丸' in notes_ph, f"v15 notes placeholder should not mention 救生衣: {notes_ph}"

                        # v15: Custom 14-day mini calendar picker
                        assert dlg.locator('input[name="trip_date"]').get_attribute('data-max') == expected_max
                        dlg.locator('.cp-date-trigger').click()
                        expect(dlg.locator('.cp-cal-pop')).to_be_visible()
                        expect(dlg.locator('.cp-cal-day:not(:disabled)')).to_have_count(15)
                        cal_check = dlg.evaluate("""() => {
                          const inp = document.querySelector('#cp-dialog input[name="trip_date"]');
                          const min = inp.dataset.min, max = inp.dataset.max;
                          const disabledDays = [...document.querySelectorAll('#cp-dialog .cp-cal-day:disabled')].map(b => b.dataset.calIso);
                          return {
                            disabledCount: disabledDays.length,
                            allOutsideRange: disabledDays.every(d => d < min || d > max)
                          };
                        }""")
                        assert cal_check['disabledCount'] > 0 and cal_check['allOutsideRange'], f"Calendar disabled days wrong: {cal_check}"
                        target_day_btn = dlg.locator('.cp-cal-day:not(:disabled)').nth(2)
                        picked_iso = target_day_btn.get_attribute('data-cal-iso')
                        target_day_btn.click()
                        expect(dlg.locator('.cp-cal-pop')).to_be_hidden()
                        expect(dlg.locator('input[name="trip_date"]')).to_have_value(picked_iso)

                        dlg_bg = dlg.evaluate("el => getComputedStyle(el).backgroundColor")
                        assert not dlg_bg.startswith('rgba(') or dlg_bg.endswith(', 1)'), f"#cp-dialog should be opaque, got: {dlg_bg}"

                        date_region_overlap = page.evaluate("""() => {
                          const d = document.querySelector('#cp-dialog .cp-date-trigger').getBoundingClientRect();
                          const r = document.querySelector('#cp-dialog select[name="region"]').getBoundingClientRect();
                          return d.bottom > r.top + 1;
                        }""")
                        assert not date_region_overlap, "Date trigger overlapped region select!"

                        # v17: 出發時間 label without （滾動選擇）, seats row ABOVE auto-calc card, uniform 44px form control heights
                        form_labels_text = dlg.locator('.cp-label').all_inner_texts()
                        assert '出發時間 *' in form_labels_text, f"Expected exact '出發時間 *' label, got: {form_labels_text}"
                        assert not any('滾動選擇' in t for t in form_labels_text), f"Should not mention 滾動選擇: {form_labels_text}"
                        v17_layout = page.evaluate("""() => {
                          const seats = document.querySelector('#cp-dialog [data-cp-block="angler-seats"]').getBoundingClientRect();
                          const calc = document.querySelector('#cp-dialog #cp-auto-calc').getBoundingClientRect();
                          const sels = [
                            '#cp-dialog .cp-date-trigger',
                            '#cp-dialog select[name="start_time"]',
                            '#cp-dialog select[name="end_time"]',
                            '#cp-dialog select[name="region"]',
                            '#cp-dialog input[name="pier"]',
                            '#cp-dialog input[name="price_per_person"]',
                            '#cp-dialog input[name="angler_total_seats"]',
                            '#cp-dialog select[name="angler_booked_seats"]',
                            '#cp-dialog [data-cp-block="angler-seats"] .cp-readonly-val',
                            '#cp-dialog input[name="whatsapp"]',
                          ];
                          const heights = Object.fromEntries(sels.map(s => [s, Math.round(document.querySelector(s).getBoundingClientRect().height)]));
                          return { seatsTop: seats.top, seatsBottom: seats.bottom, calcTop: calc.top, heights };
                        }""")
                        assert v17_layout['seatsBottom'] <= v17_layout['calcTop'] + 1, f"Seats row should be above auto-calc card: {v17_layout}"
                        assert all(h == 44 for h in v17_layout['heights'].values()), f"All single-line form controls must be 44px tall: {v17_layout['heights']}"

                        # v14 (4A): 計費方式 toggle & redundant #cp-calc-sub removed; all angler shares use total ÷ seats auto-calc
                        expect(dlg.locator('[data-cp-block="angler-price-mode"]')).to_have_count(0)
                        expect(dlg.locator('button[data-price-mode]')).to_have_count(0)
                        expect(dlg.locator('#cp-calc-sub')).to_have_count(0)
                        expect(dlg.locator('button[data-share-opt="boat_join"]')).to_have_text('約腳搵船')
                        dlg.locator('button[data-share-opt="boat_join"]').click()
                        expect(dlg.locator('#cp-auto-calc')).to_be_visible()
                        expect(dlg.locator('#cp-price-label')).to_have_text('全船總費用（HKD）*')
                        expect(dlg.locator('input[name="price_note"]')).to_have_value('除人數')

                        # v15 (2A): Live auto-calculation with deep charcoal total/seats + FishPort teal per-person,
                        # plus 3-col seats row (全船總人數 * | 已有 * | read-only 仲差)
                        dlg.locator('button[data-share-opt="charter_split"]').click()
                        expect(dlg.locator('[data-cp-block="angler-seats"].cp-row-3')).to_have_count(1)
                        expect(dlg.locator('[data-cp-block="angler-seats"] .cp-label')).to_have_text(['全船總人數 *', '已有 *', '仲差'])
                        dlg.locator('input[name="price_per_person"]').fill('1200')
                        dlg.locator('input[name="angler_total_seats"]').fill('6')
                        booked_sel = dlg.locator('select[name="angler_booked_seats"]')
                        expect(booked_sel.locator('option')).to_have_text(['1 位', '2 位', '3 位', '4 位', '5 位'])
                        expect(dlg.locator('#cp-angler-need')).to_have_text('5')
                        dlg.locator('input[name="angler_total_seats"]').fill('4')
                        expect(booked_sel.locator('option')).to_have_text(['1 位', '2 位', '3 位'])
                        booked_sel.select_option('2')
                        expect(dlg.locator('#cp-angler-need')).to_have_text('2')
                        expect(dlg.locator('#cp-calc-total')).to_have_text('$1,200')
                        expect(dlg.locator('#cp-calc-seats')).to_have_text('4 位')
                        expect(dlg.locator('#cp-calc-per')).to_have_text('約 $300/位')
                        calc_colors = dlg.evaluate("""d => ({
                          total: getComputedStyle(d.querySelector('#cp-calc-total')).color,
                          seats: getComputedStyle(d.querySelector('#cp-calc-seats')).color,
                          per: getComputedStyle(d.querySelector('#cp-calc-per')).color
                        })""")
                        assert calc_colors['total'] == 'rgb(15, 23, 42)' and calc_colors['seats'] == 'rgb(15, 23, 42)', \
                            f"v15 2A total & seats should be deep charcoal rgb(15, 23, 42), got: {calc_colors}"
                        assert calc_colors['per'] == 'rgb(15, 118, 110)', \
                            f"v15 2A per-person should be FishPort teal rgb(15, 118, 110), got: {calc_colors}"

                        # v14: Region options trimmed to 西貢/流浮山/大埔/離島/其他, with free-text input when 其他 is chosen
                        create_reg = dlg.locator('select[name="region"]')
                        expect(create_reg.locator('option')).to_have_text(['西貢', '流浮山', '大埔', '離島', '其他'])
                        create_reg.select_option('其他')
                        reg_custom = dlg.locator('input[name="region_custom"]')
                        expect(reg_custom).to_be_visible()
                        reg_custom.fill('香港仔')
                        create_reg.select_option('流浮山')
                        expect(reg_custom).to_be_hidden()

                        dlg.locator('select[name="start_time"]').select_option('08:30')
                        dlg.locator('select[name="end_time"]').select_option('14:30')
                        dlg.locator('input[name="pier"]').fill('流浮山')
                        dlg.locator('input[name="whatsapp"]').fill('92223333')
                        dlg.locator('input[name="agree"]').check()
                        dlg.get_by_role('button', name='發佈拼船團').click()
                        expect(dlg).to_contain_text('拼船團已發佈')
                        created_promo = dlg.locator('#cp-promo-preview').inner_text()
                        assert '08:30–14:30' in created_promo, f"Time range missing: {created_promo}"
                        assert '\n\n上船地點：流浮山\n\n' in created_promo and '流浮山（流浮山）' not in created_promo, \
                            f"Location not deduplicated or missing blank-line spacing in promo: {created_promo!r}"
                        assert '價格：全船約 $1,200（4 位均分，每位約 $300）' in created_promo, \
                            f"Split price promo should show total + per-person: {created_promo}"
                        assert not EMOJI_RE.search(created_promo), f"Emoji in created promo: {created_promo}"
                        created_angler_id = page.evaluate('window.__carpoolTest.created[window.__carpoolTest.created.length - 1].id')
                        dlg.locator('[data-close]').click()
                        expect(cards).to_have_count(6)

                        # 8b. v16: Trying to create a 2nd angler_share trip on the same day -> CARPOOL_ANGLER_DAILY_LIMIT popup
                        page.locator('button[data-cp-action="open-create"]').click()
                        dlg.locator('input[name="price_per_person"]').fill('800')
                        dlg.locator('input[name="pier"]').fill('西貢公眾碼頭')
                        dlg.locator('input[name="whatsapp"]').fill('92223333')
                        dlg.locator('input[name="agree"]').check()
                        dlg.get_by_role('button', name='發佈拼船團').click()
                        expect(dlg.locator('.cp-limit-overlay')).to_be_visible()
                        expect(dlg.locator('.cp-limit-msg')).to_contain_text('普通用戶每日最多只可發起 1 個')
                        expect(dlg.locator('.com-error')).to_have_text('')
                        dlg.locator('.cp-limit-ok').click()
                        expect(dlg.locator('.cp-limit-overlay')).to_have_count(0)
                        dlg.locator('[data-close]').click()

                        # 9. Single-boat verified captain (non-admin): auto-locked boat, NO identity toggle, NO auto-calculator, 3-col boat seats with auto 仲差
                        page.evaluate("() => { window.__carpoolTest.forceVerifiedCaptain = true; }")
                        page.locator('button[data-cp-action="open-create"]').click()
                        expect(dlg.locator('h2')).to_contain_text('✓ 認證船家')
                        expect(dlg.locator('button[data-kind-opt]')).to_have_count(0)
                        expect(dlg.locator('.cp-boat-locked')).to_be_visible()
                        expect(dlg.locator('.cp-boat-locked')).to_contain_text('西貢阿明艇釣')
                        expect(dlg.locator('select[name="merchant_id"]')).to_have_count(0)
                        expect(dlg.locator('#cp-auto-calc')).to_be_hidden()
                        expect(dlg.locator('[data-cp-block="angler-price-mode"]')).to_have_count(0)
                        expect(dlg.locator('[data-cp-block="boat-seats"].cp-row-3')).to_have_count(1)
                        expect(dlg.locator('[data-cp-block="boat-seats"] .cp-label')).to_have_text(['全船總人數 *', '已有 *', '仲差'])
                        expect(dlg.locator('select[name="external_booked_seats"] option')).to_have_text(['0 位', '1 位', '2 位', '3 位', '4 位', '5 位'])
                        dlg.locator('select[name="external_booked_seats"]').select_option('2')
                        expect(dlg.locator('#cp-boat-need')).to_have_text('4')
                        expect(dlg.locator('input[name="price_note"]')).to_have_value('')
                        expect(dlg.locator('#cp-price-label')).to_have_text('人均預計費用（HKD）*')
                        dlg.locator('[data-close]').click()
                        page.evaluate("() => { window.__carpoolTest.forceVerifiedCaptain = false; }")

                        # 10. Report carpool modal (opened via detail modal from compact hall card)
                        boat_card = page.locator('.cp-card[data-cp-id="aaaa1111-1111-4111-8111-111111111111"]')
                        boat_card.click()
                        expect(dlg).to_have_class('ui-glass-card com-dialog cp-dialog is-detail')
                        dlg.locator('button[data-cp-action="report"]').click()
                        expect(dlg).to_be_visible()
                        dlg.locator('select[name="reason"]').select_option('scam')
                        dlg.get_by_role('button', name='送出檢舉').click()
                        expect(dlg).not_to_be_visible()
                        assert page.evaluate('window.__carpoolTest.reports.length') == 1

                        # 11. Notification bell -> color-coded cards + deep link + v8 cancelled host card & hide record
                        bell = page.locator('#header').get_by_role('button', name='通知', exact=True)
                        bell.click()
                        sheet = page.get_by_role('dialog', name='通知')
                        expect(sheet).to_be_visible()
                        expect(sheet.locator('.com-nt-item.com-nt-info')).to_contain_text('拼船新申請')
                        expect(sheet.locator('.com-nt-item.com-nt-info .com-nt-subject')).to_have_text('阿強釣友')
                        expect(sheet.locator('.com-nt-item.com-nt-warn')).to_contain_text('出發集合提醒')
                        expect(sheet.locator('.com-nt-item.com-nt-danger')).to_contain_text('改期／天氣通知')
                        bell_text_1 = sheet.inner_text()
                        assert not EMOJI_RE.search(bell_text_1), f"Emoji found in notifications: {EMOJI_RE.findall(bell_text_1)}"
                        sheet.locator('.com-notifications button').first.click()
                        expect(page.locator('button[data-cp-filter="mine"]')).to_have_attribute('aria-pressed', 'true')
                        expect(my_card).to_have_class('ui-glass-card cp-card is-full cp-highlight')

                        # 11a. v15 (6A): Open full card in '我的' omits duplicate top-right '仲差 X 位' pill, keeping only progress bar right-side label
                        open_mine_card = page.locator(f'.cp-card[data-cp-id="{created_angler_id}"]')
                        expect(open_mine_card).to_be_visible()
                        expect(open_mine_card.locator('.cp-card-top .cp-pill-open')).to_have_count(0)
                        expect(open_mine_card.locator('.cp-progress-head')).to_contain_text('仲差 2 位')

                        # 11b. v8 Cancelled host card in '我的': vivid red non-faded pill, no duplicate progress, hide record
                        cancelled_card = page.locator('.cp-card[data-cp-id="dddd4444-4444-4444-8444-444444444444"]')
                        expect(cancelled_card).to_be_visible()
                        expect(cancelled_card).to_contain_text('流浮山')
                        expect(cancelled_card).not_to_contain_text('流浮山（流浮山）')
                        expect(cancelled_card.locator('.cp-num-total')).to_have_text('$500')
                        expect(cancelled_card.locator('.cp-num-per')).to_have_text('每位約 $100')
                        expect(cancelled_card).to_contain_text('取消原因：風浪過大改期')
                        expect(cancelled_card.locator('.cp-progress')).to_have_count(0)
                        cancel_pill_style = cancelled_card.evaluate("""card => {
                          const pill = card.querySelector('.cp-pill-cancelled');
                          const cardCs = getComputedStyle(card);
                          const pillCs = pill ? getComputedStyle(pill) : null;
                          return {
                            cardOpacity: cardCs.opacity,
                            pillText: pill ? pill.textContent.trim() : '',
                            pillOpacity: pillCs ? pillCs.opacity : '',
                            pillBg: pillCs ? pillCs.backgroundColor : '',
                            pillColor: pillCs ? pillCs.color : '',
                            pillFontSize: pillCs ? parseFloat(pillCs.fontSize) : 0
                          };
                        }""")
                        assert cancel_pill_style['cardOpacity'] == '1' and cancel_pill_style['pillOpacity'] == '1', \
                            f"Cancelled card/pill should not be faded: {cancel_pill_style}"
                        assert cancel_pill_style['pillText'] == '已取消' and cancel_pill_style['pillFontSize'] >= 13.5, \
                            f"Cancelled pill text/size wrong: {cancel_pill_style}"
                        bg_rgb = [int(n) for n in re.findall(r'\d+', cancel_pill_style['pillBg'])[:3]]
                        assert len(bg_rgb) == 3 and bg_rgb[0] >= 180 and bg_rgb[1] <= 90 and bg_rgb[2] <= 90, \
                            f"Cancelled pill background should be vivid red, got: {cancel_pill_style}"
                        expect(cancelled_card.locator('button[data-cp-action="manage"]')).to_have_text('查看名單')
                        hide_btn = cancelled_card.locator('button[data-cp-action="hide-cancelled"]')
                        expect(hide_btn).to_have_text('隱藏此記錄')
                        hide_btn.click()
                        expect(cancelled_card).to_have_count(0)
                        # Persists when switching away and back to '我的'
                        page.locator('button[data-cp-filter="all"]').click()
                        page.locator('button[data-cp-filter="mine"]').click()
                        expect(cancelled_card).to_have_count(0)

                        # 12. v9 Outer boat directory list ('漁具店・船家' -> '船家'):
                        # Sorted by monthly Rank 1->2->3 -> remaining verified -> unverified last, with 3-tier luxury crowns
                        page.evaluate("() => switchView('shops')")
                        P2['active_view'](page, 'shops')
                        page.locator('[data-mer-type="boat"]').click()
                        mer_cards = page.locator('.mer-card')
                        expect(mer_cards).to_have_count(5)
                        expect(mer_cards.nth(0)).to_contain_text('西貢阿明艇釣')
                        expect(mer_cards.nth(0)).to_have_class('ui-glass-card mer-card is-verified-boat')
                        expect(mer_cards.nth(0).locator('.mer-verified-row .cp-badge-boat.is-crown-1 .cp-crown-icon')).to_have_count(1)
                        expect(mer_cards.nth(0).locator('.mer-verified-row .cp-badge-boat.is-crown-1 .cp-rank-num')).to_have_text('第1名')
                        expect(mer_cards.nth(0).locator('.mer-verified-row')).to_contain_text('招募中 3 團')

                        expect(mer_cards.nth(1)).to_contain_text('屯門新哥快艇')
                        expect(mer_cards.nth(1)).to_have_class('ui-glass-card mer-card is-verified-boat')
                        expect(mer_cards.nth(1).locator('.mer-verified-row .cp-badge-boat.is-crown-2 .cp-rank-num')).to_have_text('第2名')
                        expect(mer_cards.nth(1).locator('.mer-verified-row')).to_contain_text('招募中 1 團')

                        expect(mer_cards.nth(2)).to_contain_text('南丫海龍快艇')
                        expect(mer_cards.nth(2)).to_have_class('ui-glass-card mer-card is-verified-boat')
                        expect(mer_cards.nth(2).locator('.mer-verified-row .cp-badge-boat.is-crown-3 .cp-rank-num')).to_have_text('第3名')
                        expect(mer_cards.nth(2).locator('.mer-verified-row')).to_contain_text('招募中 1 團')

                        expect(mer_cards.nth(3)).to_contain_text('香港仔新手艇')
                        expect(mer_cards.nth(3)).to_have_class('ui-glass-card mer-card is-verified-boat')
                        expect(mer_cards.nth(3).locator('.mer-verified-row .cp-badge-boat.is-crown')).to_have_count(0)
                        expect(mer_cards.nth(3).locator('.mer-verified-row .cp-badge-boat .cp-check-mark')).to_have_text('✓')
                        expect(mer_cards.nth(3).locator('.mer-verified-row')).to_contain_text('✓ 認證船家')

                        expect(mer_cards.nth(4)).to_contain_text('呀燊免費黃頁船家')
                        expect(mer_cards.nth(4).locator('.mer-verified-row')).to_have_count(0)

                        # 13. v4/v9 Verified-only boat detail page gating + compact badge + horizontal 查看 + 3-line facts
                        # 13a. Unverified FREE boat detail page MUST hide .mer-carpool-section completely
                        page.evaluate("() => window.merchantsLib.openBoat('33333333-3333-4333-8333-333333333333')")
                        P2['active_view'](page, 'shops')
                        expect(page.locator('#header')).to_contain_text('呀燊免費黃頁船家')
                        mer_sec = page.locator('.mer-carpool-section')
                        expect(mer_sec).to_be_hidden()
                        expect(page.locator('[data-cp-mer-create]')).to_have_count(0)

                        # 13b. Jump from ✓ 認證船家 -> Verified boat detail page -> compact #1 crown badge + 3-line facts + horizontal 查看
                        page.evaluate("() => { state.isAdmin = true; }")
                        page.locator('#bottom-nav button[data-view="community"]').click()
                        P2['active_view'](page, 'community')
                        page.locator('#view-community .com-tabs [data-id="carpool"]').click()
                        page.locator('button[data-cp-filter="captains"]').click()
                        page.locator('.cp-captain-card').first.locator('button[data-cp-action="open-boat-detail"]').click()
                        P2['active_view'](page, 'shops')
                        expect(mer_sec).to_be_visible()
                        expect(mer_sec).to_contain_text('近期拼船團')
                        expect(mer_sec.locator('.cp-mer-stats')).to_contain_text('本月成團 5 次')
                        expect(mer_sec.locator('.cp-mer-stats')).to_contain_text('總成團 12 次')
                        expect(mer_sec.locator('.cp-mer-stats')).to_contain_text('總服務 58 位釣友')
                        expect(mer_sec.locator('.cp-mer-list')).not_to_contain_text('已滿員')
                        expect(mer_sec.locator('.cp-badge-boat.is-crown-1 .cp-crown-icon').first).to_be_visible()
                        expect(mer_sec.locator('.cp-mer-item').first.locator('.cp-mer-facts dt')).to_have_text(['上船地點', '價格', '人數'])
                        expect(mer_sec).not_to_contain_text('艇釣沉底')
                        mer_geo = page.evaluate("""() => {
                          const item = document.querySelector('.mer-carpool-section .cp-mer-item');
                          const badge = item ? item.querySelector('.cp-mer-item-info .cp-badge') : null;
                          const btn = item ? item.querySelector('.cp-mer-open-btn') : null;
                          const rows = item ? [...item.querySelectorAll('.cp-mer-facts > div')] : [];
                          return {
                            itemWidth: item ? Math.round(item.getBoundingClientRect().width) : 0,
                            badgeWidth: badge ? Math.round(badge.getBoundingClientRect().width) : 0,
                            btnWidth: btn ? Math.round(btn.getBoundingClientRect().width) : 0,
                            btnHeight: btn ? Math.round(btn.getBoundingClientRect().height) : 0,
                            rowTops: rows.map(r => Math.round(r.getBoundingClientRect().top))
                          };
                        }""")
                        assert mer_geo['badgeWidth'] > 0 and mer_geo['badgeWidth'] <= 200 and mer_geo['badgeWidth'] < mer_geo['itemWidth'] - 80, \
                            f"Merchant item badge stretched too wide: {mer_geo}"
                        assert mer_geo['btnWidth'] >= 56 and mer_geo['btnHeight'] <= 46, \
                            f"Merchant item '查看' button wrapped vertically: {mer_geo}"
                        assert len(mer_geo['rowTops']) == 3 and mer_geo['rowTops'][0] < mer_geo['rowTops'][1] < mer_geo['rowTops'][2], \
                            f"Merchant item 上船地點/價格/人數 not stacked on 3 lines: {mer_geo}"
                        mer_sec.get_by_role('button', name='搵人夾呢位船家嘅船').click()

                        # 13c. v14 (4A): Opens angler_share (boat_join) pre-linked to verified boat with split total (450 × 6 = 2700); toggling boat_direct uses per-person (450)
                        P2['active_view'](page, 'community')
                        expect(page.locator('#view-community .com-tabs [data-id="carpool"]')).to_have_attribute('aria-pressed', 'true')
                        expect(dlg).to_be_visible()
                        expect(dlg.locator('button[data-kind-opt="angler_share"]')).to_have_class('filter-chip active')
                        expect(dlg.locator('#cp-price-label')).to_have_text('全船總費用（HKD）*')
                        expect(dlg.locator('input[name="price_note"]')).to_have_value('除人數')
                        expect(dlg.locator('#cp-auto-calc')).to_be_visible()
                        expect(dlg.locator('input[name="price_per_person"]')).to_have_value('2700')
                        dlg.locator('button[data-share-opt="charter_split"]').click()
                        expect(dlg.locator('input[name="price_note"]')).to_have_value('除人數')
                        expect(dlg.locator('#cp-auto-calc')).to_be_visible()
                        dlg.locator('button[data-kind-opt="boat_direct"]').click()
                        expect(dlg.locator('input[name="price_note"]')).to_have_value('')
                        expect(dlg.locator('#cp-auto-calc')).to_be_hidden()
                        expect(dlg.locator('input[name="price_per_person"]')).to_have_value('450')
                        dlg.locator('button[data-kind-opt="angler_share"]').click()
                        expect(dlg.locator('input[name="price_note"]')).to_have_value('除人數')
                        expect(dlg.locator('#cp-auto-calc')).to_be_visible()
                        dlg.locator('button[data-share-opt="boat_join"]').click()
                        expect(dlg.locator('input[name="price_note"]')).to_have_value('除人數')
                        expect(dlg.locator('#cp-auto-calc')).to_be_visible()
                        expect(dlg).to_contain_text('夾緊船家：西貢阿明艇釣')
                        expect(dlg).to_contain_text('發佈後即時通知船家確認檔期')
                        expect(dlg.locator('button[data-booked-opt="pending_confirm"]')).to_have_class('filter-chip active')
                        expect(dlg.locator('input[name="pier"]')).to_have_value('西貢公眾碼頭')
                        dlg.locator('input[name="price_per_person"]').fill('2700')
                        dlg.locator('input[name="whatsapp"]').fill('95554444')
                        dlg.locator('input[name="agree"]').check()
                        dlg.get_by_role('button', name='發佈拼船團').click()
                        expect(dlg).to_contain_text('拼船團已發佈')
                        dlg.locator('[data-close]').click()

                        # 13d. Compact card shows '待覆檔期' -> tap opens detail modal with captain inquiry action strip
                        inq_id = page.evaluate('window.__carpoolTest.created[window.__carpoolTest.created.length - 1].id')
                        inq_card = page.locator(f'.cp-card[data-cp-id="{inq_id}"]')
                        expect(inq_card).to_contain_text('待覆檔期')
                        inq_card.click()
                        expect(dlg).to_have_class('ui-glass-card com-dialog cp-dialog is-detail')
                        expect(dlg).to_contain_text('湊夠人先訂船')
                        expect(dlg).to_contain_text('釣友正夾你嘅船')
                        expect(dlg.locator('button[data-cp-action="captain-full"]')).to_be_visible()
                        expect(dlg.locator('button[data-cp-action="captain-avail"]')).to_be_visible()

                        # Captain taps '當日已滿 · 提醒改期' -> warning banner updates live in detail modal
                        dlg.locator('button[data-cp-action="captain-full"]').click()
                        expect(dlg).to_contain_text('船家提示：該日已滿')

                        # Captain taps '當日有期 · WhatsApp 團長' -> green confirmed banner + plain-text prefilled WhatsApp opened
                        dlg.locator('button[data-cp-action="captain-avail"]').click()
                        expect(dlg).to_contain_text('船家已覆：當日暫時有期')
                        opened_wa = page.evaluate('window.__carpoolTest.openedUrls[window.__carpoolTest.openedUrls.length - 1] || ""')
                        assert 'wa.me/85295554444' in opened_wa, f"Captain WhatsApp inquiry URL missing: {opened_wa}"
                        decoded_wa = unquote(opened_wa)
                        assert '當日暫時有期' in decoded_wa, f"Captain WhatsApp prefill text missing: {decoded_wa}"
                        assert not EMOJI_RE.search(decoded_wa), f"Emoji in captain WhatsApp inquiry: {decoded_wa}"
                        # v18: Global background #main scroll lock while any dialog[open] is shown, restored on close
                        lock_open = page.evaluate("""() => {
                          const m = getComputedStyle(document.getElementById('main'));
                          return { overflowY: m.overflowY, touchAction: m.touchAction, overscroll: m.overscrollBehaviorY };
                        }""")
                        assert lock_open['overflowY'] == 'hidden' and lock_open['touchAction'] == 'none', \
                            f"#main was not scroll-locked while #cp-dialog open: {lock_open}"
                        dlg.locator('[data-close]').click()
                        lock_closed = page.evaluate("""() => {
                          const m = getComputedStyle(document.getElementById('main'));
                          return { overflowY: m.overflowY, touchAction: m.touchAction };
                        }""")
                        assert lock_closed['overflowY'] == 'auto' and lock_closed['touchAction'] != 'none', \
                            f"#main scroll lock did not restore after closing #cp-dialog: {lock_closed}"

                        # v18: Also verify .modal-overlay.show locks #main across My/Settings/shared sheets
                        modal_lock = page.evaluate("""() => {
                          const ov = document.querySelector('.modal-overlay');
                          if (!ov) return null;
                          ov.classList.add('show');
                          const onStyle = getComputedStyle(document.getElementById('main'));
                          const on = { overflowY: onStyle.overflowY, touchAction: onStyle.touchAction };
                          ov.classList.remove('show');
                          const offStyle = getComputedStyle(document.getElementById('main'));
                          const off = { overflowY: offStyle.overflowY, touchAction: offStyle.touchAction };
                          return { on, off };
                        }""")
                        assert modal_lock and modal_lock['on']['overflowY'] == 'hidden' and modal_lock['on']['touchAction'] == 'none', \
                            f"#main not locked when .modal-overlay.show active: {modal_lock}"
                        assert modal_lock['off']['overflowY'] == 'auto' and modal_lock['off']['touchAction'] != 'none', \
                            f"#main did not restore when .modal-overlay.show closed: {modal_lock}"

                        # 13e. Bell displays color-coded carpool_boat_inquiry (info) + carpool_boat_status (avail green vs danger red)
                        bell.click()
                        expect(sheet).to_be_visible()
                        expect(sheet.locator('.com-nt-item.com-nt-avail')).to_contain_text('✓ 船家回覆 · 當日有期')
                        expect(sheet.locator('.com-nt-item.com-nt-danger', has_text='船家回覆 · 當日已滿')).to_be_visible()
                        expect(sheet.locator('.com-nt-item.com-nt-info', has_text='新夾船查詢')).to_be_visible()
                        nt_colors = page.evaluate("""() => {
                          const avail = document.querySelector('.com-nt-item.com-nt-avail');
                          const danger = document.querySelector('.com-nt-item.com-nt-danger');
                          return {
                            availBorder: avail ? getComputedStyle(avail).borderLeftColor : '',
                            dangerBorder: danger ? getComputedStyle(danger).borderLeftColor : ''
                          };
                        }""")
                        assert nt_colors['availBorder'] and nt_colors['dangerBorder'] and nt_colors['availBorder'] != nt_colors['dangerBorder'], \
                            f"Notification tones did not have distinct accent colors: {nt_colors}"
                        bell_text_2 = sheet.inner_text()
                        assert not EMOJI_RE.search(bell_text_2), f"Emoji found in inquiry/status notifications: {EMOJI_RE.findall(bell_text_2)}"
                        sheet.locator('[data-close], .com-close, button').first.click()

                        # 14. v22 checks: Home AI card full-width CTA + Stage 1 milestone (3A), modal intro copy,
                        # AI collector using shared Fish Picker (all 61 built-in species), strict taxonomy tabs,
                        # Record page Top 6 + 3-per-row, 3-toggle push settings, dual-thumbnail helper
                        page.evaluate("switchView('home')")
                        home_ai = page.locator('#home-ai-collector')
                        expect(home_ai).to_be_visible()
                        expect(home_ai).to_contain_text('共建香港專用 AI 認魚系統')
                        expect(home_ai).to_contain_text('第一階段')
                        expect(home_ai).to_contain_text('342')
                        expect(home_ai).to_contain_text('500')
                        home_layout = page.evaluate("""() => {
                          const hero = document.querySelector('#view-home .ui-home-hero')?.getBoundingClientRect();
                          const card = document.querySelector('#home-ai-collector')?.getBoundingClientRect();
                          const btnEl = document.querySelector('#home-ai-collector .ai-home-btn');
                          const btn = btnEl?.getBoundingClientRect();
                          const btnBg = btnEl ? getComputedStyle(btnEl).backgroundImage : '';
                          return { heroH: hero?.height || 0, cardW: card?.width || 0, btnW: btn?.width || 0, btnH: btn?.height || 0, btnBg };
                        }""")
                        assert home_layout['heroH'] <= 220, f"Home hero too tall (expected compact 1A): {home_layout}"
                        assert home_layout['btnW'] > home_layout['cardW'] * 0.75 and home_layout['btnH'] >= 44, \
                            f"Home AI card CTA should be full-width >=44px tall: {home_layout}"
                        assert 'linear-gradient' in home_layout['btnBg'], \
                            f"Home AI CTA missing bright blue gradient: {home_layout}"

                        home_ai.locator('.ai-home-btn').click()
                        ai_dlg = page.locator('#ai-collector-dialog')
                        expect(ai_dlg).to_be_visible()
                        expect(ai_dlg).to_contain_text('以前影落嘅舊魚相都得')
                        expect(ai_dlg).to_contain_text('相片只作 AI 訓練，絕不公開')
                        expect(ai_dlg.locator('.ai-col-chip')).to_have_count(0)
                        ai_text = ai_dlg.inner_text()
                        assert not EMOJI_RE.search(ai_text), f"Emoji found in AI collector modal: {EMOJI_RE.findall(ai_text)}"

                        # Open shared Fish Picker from AI collector (all 61 built-in species, no 其他)
                        ai_dlg.locator('#ai-col-pick-fish').click()
                        fp_dlg = page.locator('#fish-picker-dialog')
                        expect(fp_dlg).to_be_visible()
                        fp_info = page.evaluate("""() => {
                          const cards = [...document.querySelectorAll('#fp-grid .fp-card')].map(el => el.dataset.fpSpecies);
                          const cols = getComputedStyle(document.getElementById('fp-grid')).gridTemplateColumns.trim().split(/\\s+/).length;
                          const m = getComputedStyle(document.getElementById('main'));
                          return {
                            count: cards.length,
                            hasOther: cards.includes('其他'),
                            cols,
                            locked: m.overflowY === 'hidden' && m.touchAction === 'none'
                          };
                        }""")
                        assert fp_info['count'] == 61 and not fp_info['hasOther'], f"AI Fish Picker species invalid: {fp_info}"
                        assert fp_info['cols'] == 3, f"Fish Picker grid not 3 columns: {fp_info}"
                        assert fp_info['locked'], f"#main not scroll-locked while #fish-picker-dialog open: {fp_info}"

                        # Strict taxonomy checks: 鱲魚 only true Sparidae (5, 油蠟 moved to 近岸／碼頭), 石斑 only true groupers (8), 有毒／刺棘 all 13
                        fp_dlg.locator('[data-fp-cat="鱲魚"]').click()
                        expect(fp_dlg.locator('#fp-grid .fp-card')).to_have_count(5)
                        expect(fp_dlg.locator('#fp-grid [data-fp-species="黃腳鱲"]')).to_be_visible()
                        expect(fp_dlg.locator('#fp-grid [data-fp-species="絲鱲"]')).to_be_visible()
                        expect(fp_dlg.locator('#fp-grid [data-fp-species="油蠟"]')).to_have_count(0)
                        expect(fp_dlg.locator('#fp-grid [data-fp-species="石剎"]')).to_have_count(0)
                        expect(fp_dlg.locator('#fp-grid [data-fp-species="黃立鯧"]')).to_have_count(0)
                        fp_dlg.locator('[data-fp-cat="近岸／碼頭"]').click()
                        expect(fp_dlg.locator('#fp-grid [data-fp-species="油蠟"]')).to_be_visible()

                        fp_dlg.locator('[data-fp-cat="石斑"]').click()
                        expect(fp_dlg.locator('#fp-grid .fp-card')).to_have_count(8)
                        expect(fp_dlg.locator('#fp-grid [data-fp-species="青斑"]')).to_be_visible()
                        expect(fp_dlg.locator('#fp-grid [data-fp-species="東星斑"]')).to_be_visible()
                        expect(fp_dlg.locator('#fp-grid [data-fp-species="石狗公"]')).to_have_count(0)

                        fp_dlg.locator('[data-fp-cat="有毒／刺棘"]').click()
                        expect(fp_dlg.locator('#fp-grid .fp-card')).to_have_count(13)
                        expect(fp_dlg.locator('#fp-grid [data-fp-species="石頭魚"]')).to_be_visible()
                        expect(fp_dlg.locator('#fp-grid [data-fp-species="泥鯭"]')).to_be_visible()

                        fp_dlg.locator('[data-fp-cat="全部"]').click()
                        fp_dlg.locator('#fp-search').fill('黃腳立')
                        expect(fp_dlg.locator('#fp-grid [data-fp-species="黃腳鱲"]')).to_be_visible()
                        fp_dlg.locator('#fp-grid [data-fp-species="黃腳鱲"]').click()
                        expect(fp_dlg).not_to_be_visible()
                        expect(ai_dlg.locator('#ai-col-pick-fish')).to_contain_text('黃腳鱲')
                        ai_dlg.locator('.ai-col-close').click()
                        expect(ai_dlg).not_to_be_visible()

                        # v20: Record page shows Top 6 in 3-column grid and opens shared Fish Picker with '其他'
                        page.evaluate("switchView('record'); document.getElementById('record-trip-dialog')?.close();")
                        rec_info = page.evaluate("""() => {
                          const grid = document.querySelector('#species-selector .sp-grid');
                          const cards = grid ? grid.querySelectorAll('.sp-card').length : 0;
                          const cols = grid ? getComputedStyle(grid).gridTemplateColumns.trim().split(/\\s+/).length : 0;
                          return { cards, cols };
                        }""")
                        assert rec_info['cards'] == 6 and rec_info['cols'] == 3, f"Record species grid not Top 6 / 3 cols: {rec_info}"
                        page.locator('#species-selector .sp-expand-btn').click()
                        expect(fp_dlg).to_be_visible()
                        expect(fp_dlg.locator('#fp-grid [data-fp-species="其他"]')).to_be_visible()
                        fp_dlg.locator('[data-fp-close]').click()
                        expect(fp_dlg).not_to_be_visible()

                        # v19: Settings notification toggles simplified to 3 categories
                        push_toggles = page.evaluate("""() => ({
                          carpool: !!document.getElementById('push-carpool'),
                          community: !!document.getElementById('push-community'),
                          leaderboard: !!document.getElementById('push-leaderboard'),
                          legacyRecords: !!document.getElementById('push-records'),
                          legacyWeather: !!document.getElementById('push-weather')
                        })""")
                        assert push_toggles['carpool'] and push_toggles['community'] and push_toggles['leaderboard'], \
                            f"Missing v19 push toggles: {push_toggles}"
                        assert not push_toggles['legacyRecords'] and not push_toggles['legacyWeather'], \
                            f"Legacy push toggles still present: {push_toggles}"

                        # v19: Dual-thumbnail helper rewrites catch-photos URLs and emits priority hints
                        thumb_check = page.evaluate("""() => {
                          const orig = SB_URL + '/storage/v1/object/public/catch-photos/u1/1700000_ab.jpg';
                          const rewritten = catchThumbUrl(orig);
                          const htmlHi = lbThumbHtml({ photo: orig, user: '阿強' }, true);
                          const htmlLo = lbThumbHtml({ photo: orig, user: '阿強' }, false);
                          return { rewritten, htmlHi, htmlLo };
                        }""")
                        assert thumb_check['rewritten'].endswith('/catch-photos/u1/thumbs/1700000_ab.jpg'), \
                            f"catchThumbUrl did not rewrite properly: {thumb_check['rewritten']}"
                        assert 'fetchpriority="high"' in thumb_check['htmlHi'] and 'loading="eager"' in thumb_check['htmlHi'], \
                            f"Priority lbThumbHtml missing eager/high: {thumb_check['htmlHi']}"
                        assert 'loading="lazy"' in thumb_check['htmlLo'] and 'data-zoom="' in thumb_check['htmlLo'], \
                            f"Non-priority lbThumbHtml invalid: {thumb_check['htmlLo']}"

                    assert not check['errors'] and not check['supabase'], check
                    page.close()
            finally:
                browser.close()
    finally:
        server.shutdown()
    print('ALL BOAT CARPOOL V20 PLAYWRIGHT CHECKS PASSED!')


if __name__ == '__main__':
    run_suite()
