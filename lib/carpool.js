/* ============================================================
 * lib/carpool.js — 釣港 船家／用戶拼船（夾船）系統 v2
 *
 * 針對 40+ 歲香港船家與散客／租艇夾船優化：
 *   - 船家專用（認證置頂、單船自動鎖定、3秒照上次開團、收訂記帳、FPS 模板、一鍵招客文、一鍵通知全團）
 *   - 釣友夾船（15秒極簡表單：租艇均分如流浮山 / 已訂船搵腳，唔受限釣港內船家）
 *   - 刪除釣法、出發時間原生滾輪選擇、24小時落訂防放飛機提示
 * ============================================================ */
(function () {
  'use strict';

  const DEFAULT_REGIONS = ['西貢', '流浮山', '大埔', '離島'];
  const REGION_OTHER = '其他';
  let dynamicRegions = [...DEFAULT_REGIONS];
  let regionsPromise = null;
  let regionsLoadedAt = 0;

  function getRegions() {
    return dynamicRegions.length ? dynamicRegions : DEFAULT_REGIONS;
  }

  function getRegionOptions() {
    return [...getRegions(), REGION_OTHER];
  }

  function normalizeRegionsList(list) {
    if (!Array.isArray(list)) return null;
    const cleaned = [];
    for (const raw of list) {
      const s = String(raw || '').trim().slice(0, 20);
      if (s && s !== REGION_OTHER && !cleaned.includes(s)) cleaned.push(s);
    }
    return cleaned.length ? cleaned : null;
  }

  async function loadRegions(force) {
    const now = Date.now();
    if (!force && regionsLoadedAt && (now - regionsLoadedAt) < 60000) return getRegions();
    if (!regionsPromise) {
      regionsPromise = (async () => {
        try {
          const rows = await callRpc('carpool_get_regions', {});
          const cleaned = normalizeRegionsList(rows);
          if (cleaned) {
            dynamicRegions = cleaned;
            regionsLoadedAt = Date.now();
          }
        } catch (_) {}
        return getRegions();
      })().finally(() => { regionsPromise = null; });
    }
    return regionsPromise;
  }

  function syncRegionSelectOptions(selectEl, includeAll) {
    if (!selectEl) return;
    const prev = selectEl.value;
    const opts = getRegionOptions();
    const head = includeAll ? '<option value="">全部地區</option>' : '';
    selectEl.innerHTML = head + opts.map(r => `<option value="${esc(r)}">${esc(r)}</option>`).join('');
    if (prev && (opts.includes(prev) || (includeAll && prev === ''))) {
      selectEl.value = prev;
    } else if (!includeAll && opts.length) {
      selectEl.value = opts[0];
    }
  }
  const TIME_OPTIONS = [
    '05:00', '05:30', '06:00', '06:30', '07:00', '07:30', '08:00', '08:30',
    '09:00', '09:30', '10:00', '10:30', '11:00', '11:30', '12:00', '12:30',
    '13:00', '13:30', '14:00', '14:30', '15:00', '15:30', '16:00', '16:30',
    '17:00', '17:30', '18:00', '18:30', '19:00', '19:30', '20:00', '20:30',
    '21:00', '21:30', '22:00', '22:30', '23:00', '23:30', '00:00'
  ];
  const TIME_PRESETS = [
    { label: '日釣 07:00–16:00', start: '07:00', end: '16:00' },
    { label: '半日 08:00–13:00', start: '08:00', end: '13:00' },
    { label: '夜釣 18:00–00:00', start: '18:00', end: '00:00' }
  ];
  const SHARE_TYPES = {
    charter_split: '租艇均分（例：流浮山）',
    boat_join: '約腳搵船'
  };
  const TRIP_TYPE_FILTERS = [
    { value: '', label: '全部類型' },
    { value: 'boat_direct', label: '認證船家' },
    { value: 'charter_split', label: '釣友夾船' },
    { value: 'boat_join', label: '約腳搵船' }
  ];
  const REPORT_REASONS = {
    scam: '疑似詐騙／不合理訂金要求',
    unlicensed: '疑無牌艇／出海安全疑慮',
    spam: '廣告／洗版',
    offensive: '冒犯或不當內容',
    other: '其他'
  };
  const CAPTAIN_CONTACT_WA = '85251789279';
  const CAPTAIN_CONTACT_TEXT = [
    '你好，我想申請加入釣港「✓ 認證船家」名錄：',
    '船名／船家稱呼：',
    '主要出發碼頭：',
    '載客上限：',
    '想了解認證船家上架詳情及合作條款。'
  ].join('\n');
  const CAPTAIN_CONTACT_URL = `https://wa.me/${CAPTAIN_CONTACT_WA}?text=${encodeURIComponent(CAPTAIN_CONTACT_TEXT)}`;
  const ERRORS = {
    CARPOOL_AUTH_REQUIRED: '請先登入帳戶再操作。',
    CARPOOL_BOAT_PERMISSION: '「✓ 認證船家」發團只限已核實認證船家或管理員使用。',
    CARPOOL_MERCHANT_NOT_FOUND: '搵唔到對應嘅船家資料。',
    CARPOOL_OPEN_LIMIT: '普通用戶同時最多只可有 2 個招募中嘅「釣友夾船」團（滿員或取消後即可再開）。',
    CARPOOL_ANGLER_DAILY_LIMIT: '普通用戶每日最多只可發起 1 個「釣友夾船」團（認證船家不設此限）。',
    CARPOOL_ANGLER_MONTHLY_LIMIT: '普通用戶每月最多只可發起 6 個「釣友夾船」團（認證船家每月無限開團）。',
    CARPOOL_BOAT_DAILY_LIMIT: '此認證船家當日已開團（每隻船每日限開 1 團，取消後先可再開）。',
    CARPOOL_BOAT_OPEN_LIMIT: '此認證船家同時最多只可有 5 個招募中嘅團（滿員或取消後即可再開）。',
    CARPOOL_BAD_INPUT: '請填齊所有必填資料。',
    CARPOOL_BAD_SEATS: '人數設定唔正確，剩餘空位必須至少有 1 位。',
    CARPOOL_BAD_DATE: '出發日期只可選擇今日起計未來 14 日內。',
    CARPOOL_BAD_WHATSAPP: '請輸入有效嘅 WhatsApp 電話號碼（例如 8 位香港號碼）。',
    CARPOOL_NOT_OPEN: '呢個拼船團已經滿員、取消或已過出發時間。',
    CARPOOL_WHATSAPP_ONLY: '呢個船家團請直接用 WhatsApp 聯絡船家報名。',
    CARPOOL_SELF_JOIN: '唔可以申請加入自己發起嘅團。',
    CARPOOL_NOT_ENOUGH_SEATS: '剩餘位數不足，請重新整理再試。',
    CARPOOL_ALREADY_APPLIED: '你已經申請或加入咗呢個團。',
    CARPOOL_PENDING_LIMIT: '同時最多只可有 3 個待確認申請，請等候回覆或撤回部分申請。',
    CARPOOL_BOOKING_NOT_FOUND: '搵唔到該報名紀錄。',
    CARPOOL_NOT_FOUND: '搵唔到呢個拼船團。',
    CARPOOL_FORBIDDEN: '你冇權限管理呢個拼船團。',
    CARPOOL_INVALID_STATE: '目前狀態已變更，請重新整理後再試。',
    CARPOOL_UNAVAILABLE: '呢個拼船團暫時無法操作。',
    COMMUNITY_BANNED_TEXT: '文字含有唔適合公開嘅用語，請改一改再試。',
    COMMUNITY_TOO_LONG: '文字超出字數上限，請簡短少少再試。'
  };
  const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];
  const HK_NUM = new Intl.NumberFormat('en-HK');
  const WA_STORAGE_KEY = 'hkf_carpool_wa';
  const TPL_STORAGE_KEY = 'hkf_carpool_tpl_v2';
  const HIDDEN_CANCELLED_KEY = 'hkf_carpool_hidden_cancelled_v1';
  // 每月 1 號 00:00（香港時間）即時重算前 3 名（>= 1 次本月成團即上榜）
  const TOP_CAPTAIN_MIN_TRIPS = 1;
  const CROWN_PALETTES = {
    1: { back: '#92400E', light: '#FFFBEB', mid: '#FACC15', dark: '#CA8A04', bandTop: '#FEF08A', bandBot: '#A16207', gem: '#E0F2FE', stroke: '#713F12' },
    2: { back: '#475569', light: '#FFFFFF', mid: '#CBD5E1', dark: '#8A9BB0', bandTop: '#F8FAFC', bandBot: '#64748B', gem: '#BAE6FD', stroke: '#334155' },
    3: { back: '#7F1D2C', light: '#FFE4DC', mid: '#F4846E', dark: '#C2414B', bandTop: '#FFD6CC', bandBot: '#991B2E', gem: '#FFF1F2', stroke: '#4C0D18' }
  };
  function crownSvg(rank) {
    const p = CROWN_PALETTES[rank] || CROWN_PALETTES[1];
    return `<svg class="cp-crown-icon is-rank-${rank}" viewBox="0 0 28 24" width="18" height="15" aria-hidden="true">`
      + `<path d="M5.2 16.5L8.3 8.2L11.6 13.4L14 7.8L16.4 13.4L19.7 8.2L22.8 16.5Z" fill="${p.back}"/>`
      + `<path d="M4.2 17.5L2.4 7.6L8.9 12.2L14 4.2V17.5Z" fill="${p.light}" stroke="${p.stroke}" stroke-width="0.65" stroke-linejoin="round"/>`
      + `<path d="M14 4.2L19.1 12.2L25.6 7.6L23.8 17.5H14Z" fill="${p.mid}" stroke="${p.stroke}" stroke-width="0.65" stroke-linejoin="round"/>`
      + `<path d="M14 4.2L16.4 17.5H11.6Z" fill="${p.light}" opacity="0.65"/>`
      + `<path d="M19.1 12.2L25.6 7.6L23.8 17.5H17.8Z" fill="${p.dark}" opacity="0.48"/>`
      + `<circle cx="14" cy="3.2" r="1.85" fill="${p.light}" stroke="${p.stroke}" stroke-width="0.6"/>`
      + `<circle cx="13.5" cy="2.7" r="0.55" fill="#FFFFFF"/>`
      + `<circle cx="2.5" cy="6.6" r="1.45" fill="${p.light}" stroke="${p.stroke}" stroke-width="0.55"/>`
      + `<circle cx="25.5" cy="6.6" r="1.45" fill="${p.mid}" stroke="${p.stroke}" stroke-width="0.55"/>`
      + `<polygon points="14,9.6 16.2,12.6 14,15.5 11.8,12.6" fill="${p.gem}" stroke="${p.stroke}" stroke-width="0.55"/>`
      + `<polygon points="14,10.2 15.1,12.2 14,12.6 12.9,12.2" fill="#FFFFFF" opacity="0.88"/>`
      + `<rect x="4.2" y="17.3" width="19.6" height="2.2" rx="1.1" fill="${p.bandTop}" stroke="${p.stroke}" stroke-width="0.55"/>`
      + `<rect x="4.6" y="19.4" width="18.8" height="2.1" rx="1.05" fill="${p.bandBot}" stroke="${p.stroke}" stroke-width="0.55"/>`
      + `<circle cx="9" cy="18.4" r="0.7" fill="#FFFFFF" opacity="0.9"/>`
      + `<circle cx="14" cy="18.4" r="0.85" fill="${p.gem}"/>`
      + `<circle cx="19" cy="18.4" r="0.7" fill="#FFFFFF" opacity="0.9"/>`
      + '</svg>';
  }

  let pendingPrefillBoat = null;
  let pendingHighlightId = null;
  let pendingFilter = null;
  let activeScreen = null;
  let topCaptainRanks = new Map();
  let verifiedBoatMap = new Map();
  let topCaptainsFetched = false;

  const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[ch]);

  function toast(msg) {
    if (typeof window.showToast === 'function') window.showToast(msg);
  }

  function currentUser() {
    const st = typeof state !== 'undefined' ? state : window.state;
    return st ? st.user : null;
  }

  function requireLogin(actionLabel) {
    if (currentUser()) return true;
    if (typeof window.promptGuestLogin === 'function') window.promptGuestLogin(actionLabel);
    else toast('請先登入帳戶' + (actionLabel ? '再' + actionLabel : ''));
    return false;
  }

  function isAdmin() {
    const st = typeof state !== 'undefined' ? state : window.state;
    return Boolean(st && st.isAdmin === true);
  }

  function client() {
    return typeof sb !== 'undefined' ? sb : (window.sb || null);
  }

  function isSchemaMissing(err) {
    const code = String(err?.code || '');
    const msg = String(err?.message || '');
    return ['42P01', '42883', 'PGRST202', 'PGRST205'].includes(code) ||
      (/carpool_/i.test(msg) && /not found|does not exist|schema cache/i.test(msg));
  }

  const QUOTA_ERROR_KEYS = [
    'CARPOOL_ANGLER_DAILY_LIMIT',
    'CARPOOL_ANGLER_MONTHLY_LIMIT',
    'CARPOOL_OPEN_LIMIT',
    'CARPOOL_BOAT_DAILY_LIMIT',
    'CARPOOL_BOAT_OPEN_LIMIT'
  ];

  function isQuotaError(err) {
    const raw = String(err?.message || '');
    return QUOTA_ERROR_KEYS.some(key => raw.includes(key));
  }

  function showLimitPopup(parentDlg, message) {
    if (!parentDlg) {
      toast(message);
      return;
    }
    parentDlg.querySelector('.cp-limit-overlay')?.remove();
    const overlay = document.createElement('div');
    overlay.className = 'cp-limit-overlay';
    overlay.innerHTML = `<div class="cp-limit-card" role="alertdialog" aria-modal="true" aria-labelledby="cp-limit-title">
      <h3 id="cp-limit-title">已達開團上限</h3>
      <p class="cp-limit-msg" role="alert">${esc(message)}</p>
      <button type="button" class="btn btn-primary cp-limit-ok">我知道了</button>
    </div>`;
    const dismiss = () => overlay.remove();
    overlay.addEventListener('click', (e) => { if (e.target === overlay) dismiss(); });
    overlay.querySelector('.cp-limit-ok')?.addEventListener('click', dismiss);
    parentDlg.appendChild(overlay);
    overlay.querySelector('.cp-limit-ok')?.focus();
  }

  function errorMessage(err, fallback = '操作未能完成，請稍後再試。') {
    const raw = String(err?.message || '');
    for (const [key, text] of Object.entries(ERRORS)) {
      if (raw.includes(key)) return text;
    }
    return fallback;
  }

  async function callRpc(name, args) {
    const db = client();
    if (!db) throw new Error('CARPOOL_AUTH_REQUIRED');
    const { data, error } = args ? await db.rpc(name, args) : await db.rpc(name);
    if (error) throw error;
    return data;
  }

  function savedWa() {
    try { return localStorage.getItem(WA_STORAGE_KEY) || ''; } catch (_) { return ''; }
  }

  function rememberWa(raw) {
    const digits = String(raw || '').replace(/\D/g, '');
    if (digits.length >= 8) {
      try { localStorage.setItem(WA_STORAGE_KEY, digits); } catch (_) {}
    }
  }

  function savedLocalTemplate() {
    try {
      const raw = localStorage.getItem(TPL_STORAGE_KEY);
      return raw ? JSON.parse(raw) : { payment: '', meeting: '' };
    } catch (_) {
      return { payment: '', meeting: '' };
    }
  }

  function saveLocalTemplate(payment, meeting) {
    try {
      localStorage.setItem(TPL_STORAGE_KEY, JSON.stringify({ payment: payment || '', meeting: meeting || '' }));
    } catch (_) {}
  }

  function hiddenCancelledSet() {
    try {
      const raw = localStorage.getItem(HIDDEN_CANCELLED_KEY);
      const arr = raw ? JSON.parse(raw) : [];
      return new Set(Array.isArray(arr) ? arr : []);
    } catch (_) {
      return new Set();
    }
  }

  function hideCancelledTrip(id) {
    if (!id) return;
    try {
      const set = hiddenCancelledSet();
      set.add(String(id));
      localStorage.setItem(HIDDEN_CANCELLED_KEY, JSON.stringify([...set].slice(-100)));
    } catch (_) {}
  }

  function computeTopCaptainRanks(boats) {
    const ranks = new Map();
    if (!Array.isArray(boats) || !boats.length) return ranks;
    const eligible = boats.filter(b => (Number(b?.monthly_completed_trips) || 0) >= TOP_CAPTAIN_MIN_TRIPS);
    if (!eligible.length) return ranks;
    eligible.sort((a, b) => {
      const mTrips = (Number(b.monthly_completed_trips) || 0) - (Number(a.monthly_completed_trips) || 0);
      if (mTrips !== 0) return mTrips;
      const mAnglers = (Number(b.monthly_served_anglers) || 0) - (Number(a.monthly_served_anglers) || 0);
      if (mAnglers !== 0) return mAnglers;
      const totTrips = (Number(b.completed_trips) || 0) - (Number(a.completed_trips) || 0);
      if (totTrips !== 0) return totTrips;
      return (Number(b.served_anglers) || 0) - (Number(a.served_anglers) || 0);
    });
    eligible.slice(0, 3).forEach((b, idx) => {
      if (b?.id) ranks.set(b.id, idx + 1);
    });
    return ranks;
  }

  async function ensureTopCaptainLoaded(force = false) {
    if (topCaptainsFetched && !force) return topCaptainRanks;
    try {
      const rows = await callRpc('carpool_verified_boats', { p_region: null });
      if (Array.isArray(rows)) {
        topCaptainRanks = computeTopCaptainRanks(rows);
        verifiedBoatMap = new Map(rows.filter(b => b?.id).map(b => [b.id, b]));
        topCaptainsFetched = true;
      }
    } catch (_) {}
    return topCaptainRanks;
  }

  function verifiedBadgeHtml(merchantId) {
    const rank = merchantId ? (topCaptainRanks.get(merchantId) || 0) : 0;
    if (rank >= 1 && rank <= 3) {
      return `<span class="cp-badge cp-badge-boat is-crown is-crown-${rank}" title="本月成團排名第 ${rank} 名">${crownSvg(rank)}<span>認證船家</span><span class="cp-rank-num">第${rank}名</span></span>`;
    }
    return '<span class="cp-badge cp-badge-boat"><span class="cp-check-mark" aria-hidden="true">✓</span> 認證船家</span>';
  }

  function sortHallTrips(items) {
    if (!Array.isArray(items) || items.length <= 1) return Array.isArray(items) ? items.slice() : [];
    const open = [];
    const others = [];
    for (const it of items) {
      if (it.status === 'open') open.push(it);
      else others.push(it);
    }

    // 1. 本月 Top 1 -> Top 2 -> Top 3：每位只置頂「最近出發嗰 1 個未滿員直開團」（防刷屏）
    const pinned = [];
    const pinnedIds = new Set();
    for (const rank of [1, 2, 3]) {
      const candidates = open
        .filter(it => it.kind === 'boat_direct' && it.merchant_id && topCaptainRanks.get(it.merchant_id) === rank && !pinnedIds.has(it.id))
        .sort((a, b) => String(a.departure_at || a.trip_date || '').localeCompare(String(b.departure_at || b.trip_date || '')));
      if (candidates.length) {
        pinned.push(candidates[0]);
        pinnedIds.add(candidates[0].id);
      }
    }

    // 2. 其餘未滿員團：按出發日期近→遠（同一日出發時，認證船家排喺釣友夾船前面）
    const restOpen = open
      .filter(it => !pinnedIds.has(it.id))
      .sort((a, b) => {
        const d = String(a.trip_date || '').localeCompare(String(b.trip_date || ''));
        if (d !== 0) return d;
        const ka = a.kind === 'boat_direct' ? 0 : 1;
        const kb = b.kind === 'boat_direct' ? 0 : 1;
        if (ka !== kb) return ka - kb;
        return String(a.departure_at || '').localeCompare(String(b.departure_at || ''));
      });

    // 3. 已滿員團沉底
    others.sort((a, b) => String(a.departure_at || a.trip_date || '').localeCompare(String(b.departure_at || b.trip_date || '')));
    return [...pinned, ...restOpen, ...others];
  }

  function formatLocation(pier, region) {
    const p = String(pier || '').trim();
    const r = String(region || '').trim();
    if (!p) return r;
    if (!r || p === r || p.includes(`（${r}）`) || p.includes(`(${r})`)) return p;
    return `${p}（${r}）`;
  }

  function isSplitPriceNote(note) {
    return /除人數|均分|平分|AA/i.test(String(note || ''));
  }

  function isSplitPricing(price, note, totalSeats, kind) {
    return kind !== 'boat_direct' && isSplitPriceNote(note) && (Number(price) || 0) > 0 && (Number(totalSeats) || 0) >= 2;
  }

  function formatPrice(price, note, style = 'card', totalSeats = 0, kind = 'boat_direct') {
    const p = Number(price) || 0;
    const n = String(note || '').trim();
    const seats = Number(totalSeats) || 0;
    if (p > 0) {
      if (isSplitPriceNote(n)) {
        if (kind !== 'boat_direct' && seats >= 2) {
          const per = Math.round(p / seats);
          return `全船約 $${HK_NUM.format(p)}（${seats} 位均分，每位約 $${HK_NUM.format(per)}）`;
        }
        return `約 $${HK_NUM.format(p)} ${n}`;
      }
      if (style === 'promo') {
        return `約 $${HK_NUM.format(p)}/位${n ? '（' + n + '）' : ''}`;
      }
      return `約 $${HK_NUM.format(p)}/位${n ? '・' + n : ''}`;
    }
    return n || '收費面議';
  }

  function formatPriceHtml(price, note, totalSeats, kind, mode = 'detail') {
    const p = Number(price) || 0;
    const n = String(note || '').trim();
    const seats = Number(totalSeats) || 0;
    if (isSplitPricing(p, n, seats, kind)) {
      const per = Math.round(p / seats);
      if (mode === 'compact') {
        return `<span class="cp-price-compact"><strong class="cp-num-per">約 $${HK_NUM.format(per)}/位</strong></span>`;
      }
      return `<span class="cp-price-split">全船 <strong class="cp-num-total">$${HK_NUM.format(p)}</strong> <span class="cp-num-op">÷</span> <strong class="cp-num-seats">${seats} 位</strong> <span class="cp-num-op">＝</span> <strong class="cp-num-per">每位約 $${HK_NUM.format(per)}</strong></span>`;
    }
    if (mode === 'compact') {
      if (p > 0) {
        return isSplitPriceNote(n)
          ? `<span class="cp-price-compact"><strong class="cp-num-per">約 $${HK_NUM.format(p)}</strong></span>`
          : `<span class="cp-price-compact"><strong class="cp-num-per">$${HK_NUM.format(p)}/位</strong></span>`;
      }
      return `<span class="cp-price-compact"><span class="cp-num-muted">${esc(n || '收費面議')}</span></span>`;
    }
    return esc(formatPrice(p, n, 'card', seats, kind));
  }

  function effectiveTemplate(detail) {
    const local = savedLocalTemplate();
    return {
      payment: (detail?.merchant_payment_template || '').trim() || local.payment || '',
      meeting: (detail?.merchant_meeting_note || '').trim() || local.meeting || ''
    };
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (_) {}
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.append(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch (_) {
      return false;
    }
  }

  function waHref(digits, message) {
    const clean = String(digits || '').replace(/\D/g, '');
    if (!clean) return message ? ('https://wa.me/?text=' + encodeURIComponent(message)) : '';
    const full = clean.length === 8 ? '852' + clean : clean;
    return 'https://wa.me/' + full + (message ? '?text=' + encodeURIComponent(message) : '');
  }

  function formatTripDate(dateStr, timeRange) {
    const parts = String(dateStr || '').split('-').map(Number);
    if (parts.length !== 3 || parts.some(Number.isNaN)) return esc(dateStr || '') + (timeRange ? ' ' + esc(timeRange) : '');
    const [y, m, d] = parts;
    const wd = WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
    const md = `${String(m).padStart(2, '0')}/${String(d).padStart(2, '0')}（${wd}）`;
    return timeRange ? `${md} ${timeRange}` : md;
  }

  function formatTripDateHtml(dateStr, timeRange) {
    const parts = String(dateStr || '').split('-').map(Number);
    if (parts.length !== 3 || parts.some(Number.isNaN)) {
      return `<span class="cp-date-day">${esc(dateStr || '')}</span>` + (timeRange ? ` <span class="cp-date-time">${esc(timeRange)}</span>` : '');
    }
    const [y, m, d] = parts;
    const wd = WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
    const md = `${String(m).padStart(2, '0')}/${String(d).padStart(2, '0')}（${wd}）`;
    return `<span class="cp-date-day">${esc(md)}</span>` + (timeRange ? ` <span class="cp-date-time">${esc(timeRange)}</span>` : '');
  }

  function todayHkIso(offsetDays = 0) {
    const now = new Date(Date.now() + offsetDays * 86400000);
    return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Hong_Kong', dateStyle: 'short' }).format(now);
  }

  function upcomingWeekendChips() {
    const baseIso = todayHkIso(0);
    const [y, m, d] = baseIso.split('-').map(Number);
    const baseUtc = Date.UTC(y, m - 1, d);
    const dow = new Date(baseUtc).getUTCDay(); // 0=Sun..6=Sat
    const toSat = (6 - dow + 7) % 7 || 7;
    const toSun = (7 - dow) % 7 || 7;
    const nextSat = toSat + 7;
    const fmt = add => {
      const dt = new Date(baseUtc + add * 86400000);
      const iso = dt.toISOString().slice(0, 10);
      return { iso, md: `${dt.getUTCMonth() + 1}/${dt.getUTCDate()}` };
    };
    const sat = fmt(toSat);
    const sun = fmt(toSun);
    const nsat = fmt(nextSat);
    return [
      { label: `今個週六 (${sat.md})`, iso: sat.iso },
      { label: `今個週日 (${sun.md})`, iso: sun.iso },
      { label: `下個週六 (${nsat.md})`, iso: nsat.iso }
    ];
  }

  function formatDateTriggerLabel(iso) {
    const parts = String(iso || '').split('-').map(Number);
    if (parts.length !== 3 || parts.some(Number.isNaN)) return String(iso || '');
    const [y, m, d] = parts;
    const dow = WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()] || '';
    return `${y}年${m}月${d}日（${dow}）`;
  }

  function renderDatePickerField(initialIso, labelText) {
    const minIso = todayHkIso(0);
    const maxIso = todayHkIso(14);
    const selIso = (initialIso && initialIso >= minIso && initialIso <= maxIso) ? initialIso : minIso;
    const [minY, minM, minD] = minIso.split('-').map(Number);
    const [maxY, maxM, maxD] = maxIso.split('-').map(Number);
    const minUtc = Date.UTC(minY, minM - 1, minD);
    const maxUtc = Date.UTC(maxY, maxM - 1, maxD);
    const startDow = new Date(minUtc).getUTCDay();
    const endDow = new Date(maxUtc).getUTCDay();
    const gridStartUtc = minUtc - startDow * 86400000;
    const gridEndUtc = maxUtc + (6 - endDow) * 86400000;

    const cells = [];
    for (let t = gridStartUtc; t <= gridEndUtc; t += 86400000) {
      const dt = new Date(t);
      const iso = dt.toISOString().slice(0, 10);
      const m = dt.getUTCMonth() + 1;
      const d = dt.getUTCDate();
      const disabled = iso < minIso || iso > maxIso;
      const isToday = iso === minIso;
      const isSel = iso === selIso;
      const showMonthMark = !disabled && d === 1 && m !== minM;
      const label = showMonthMark ? `${m}/${d}` : String(d);
      cells.push(`<button type="button" class="cp-cal-day${disabled ? ' is-disabled' : ''}${isToday ? ' is-today' : ''}${isSel ? ' is-selected' : ''}" data-cal-iso="${iso}"${disabled ? ' disabled aria-disabled="true"' : ''} aria-label="${esc(formatDateTriggerLabel(iso))}">${label}</button>`);
    }
    const headerTitle = (minY === maxY && minM === maxM)
      ? `${minY}年${minM}月`
      : (minY === maxY ? `${minY}年${minM}月 – ${maxM}月` : `${minY}年${minM}月 – ${maxY}年${maxM}月`);

    return `<div class="cp-field cp-date-picker" data-cp-date-picker>
      <span class="cp-label">${esc(labelText)}</span>
      <input type="hidden" name="trip_date" value="${esc(selIso)}" data-min="${minIso}" data-max="${maxIso}">
      <button type="button" class="cp-date-trigger" data-cal-toggle aria-expanded="false" aria-label="揀選出發日期">
        <span class="cp-date-trigger-text">${esc(formatDateTriggerLabel(selIso))}</span>
        <span class="cp-date-trigger-ico" aria-hidden="true">▾</span>
      </button>
      <div class="cp-cal-pop" data-cal-pop hidden role="group" aria-label="選擇出發日期（未來 14 日內）">
        <div class="cp-cal-head">
          <strong>${esc(headerTitle)}</strong>
          <span>只限未來 14 日內</span>
        </div>
        <div class="cp-cal-weekdays" aria-hidden="true">
          ${WEEKDAYS.map(w => `<span>${w}</span>`).join('')}
        </div>
        <div class="cp-cal-grid">${cells.join('')}</div>
      </div>
    </div>`;
  }

  function wireDatePicker(root) {
    const picker = root?.querySelector('[data-cp-date-picker]');
    if (!picker) return;
    const hiddenInput = picker.querySelector('input[name="trip_date"]');
    const toggleBtn = picker.querySelector('[data-cal-toggle]');
    const labelEl = picker.querySelector('.cp-date-trigger-text');
    const popEl = picker.querySelector('[data-cal-pop]');
    if (!hiddenInput || !toggleBtn || !popEl) return;

    const setOpen = open => {
      popEl.hidden = !open;
      toggleBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    };
    toggleBtn.onclick = () => setOpen(popEl.hidden);
    popEl.onclick = e => {
      const btn = e.target.closest('button[data-cal-iso]');
      if (!btn || btn.disabled) return;
      const iso = btn.dataset.calIso;
      if (!iso) return;
      hiddenInput.value = iso;
      if (labelEl) labelEl.textContent = formatDateTriggerLabel(iso);
      popEl.querySelectorAll('.cp-cal-day.is-selected').forEach(el => el.classList.remove('is-selected'));
      btn.classList.add('is-selected');
      setOpen(false);
    };
  }

  function splitTimeRange(rangeStr) {
    const matches = String(rangeStr || '').match(/[0-2]?\d:[0-5]\d/g) || [];
    const norm = v => v ? (v.length === 4 ? '0' + v : v) : null;
    const s = norm(matches[0]);
    const e = norm(matches[1]);
    return {
      start: TIME_OPTIONS.includes(s) ? s : '07:00',
      end: TIME_OPTIONS.includes(e) ? e : '16:00'
    };
  }

  function relativeTime(value) {
    const mins = Math.max(0, Math.floor((Date.now() - Date.parse(value)) / 60000));
    if (mins < 1) return '剛剛';
    if (mins < 60) return mins + ' 分鐘前';
    if (mins < 1440) return Math.floor(mins / 60) + ' 小時前';
    return Math.floor(mins / 1440) + ' 日前';
  }

  function buildPromoText(item) {
    const isBoat = item.kind === 'boat_direct';
    const titleTag = isBoat
      ? (item.merchant_name ? `【釣港認證船家拼船】${item.merchant_name}` : '【釣港認證船家拼船】')
      : (item.share_type === 'charter_split' ? '【釣友租艇均分搵腳】' : '【釣友夾船搵腳】');
    const dateLine = formatTripDate(item.trip_date, item.time_range);
    const locText = formatLocation(item.pier, item.region);
    const remain = Number(item.remaining_seats ?? (item.total_seats - (item.booked_seats || item.external_booked_seats || 0)));
    const seatLine = remain > 0
      ? `人數：仲差 ${remain} 位成團（已報 ${item.total_seats - remain}/${item.total_seats} 位）`
      : '人數：已滿員';
    const priceLine = `價格：${formatPrice(item.price_per_person, item.price_note, 'promo', item.total_seats, item.kind)}`;
    const lines = [
      titleTag,
      `日期：${dateLine}`,
      `上船地點：${locText}`,
      priceLine,
      seatLine
    ];
    if (!isBoat && item.merchant_name) lines.push(`船家：${item.merchant_name}`);
    if (item.notes) lines.push(`備註：${item.notes}`);
    lines.push('報名：打開「釣港 FishPort」App → 釣港圈 → 拼船，睇實時空位直接留位。');
    return lines.join('\n\n');
  }

  function buildConfirmWaMessage(detail, booking) {
    const dateLine = formatTripDate(detail.trip_date, detail.time_range);
    const locText = formatLocation(detail.pier, detail.region);
    const tpl = effectiveTemplate(detail);
    let totalFee = '';
    if (detail.price_per_person > 0) {
      totalFee = isSplitPriceNote(detail.price_note)
        ? `（${formatPrice(detail.price_per_person, detail.price_note, 'card', detail.total_seats, detail.kind)}）`
        : `（約 $${HK_NUM.format(detail.price_per_person)}/位，${booking.seats} 位共約 $${HK_NUM.format(detail.price_per_person * booking.seats)}）`;
    }
    const lines = [
      `你好 ${booking.applicant_name || '釣友'}！`,
      `我係「釣港 FishPort」${detail.merchant_name ? detail.merchant_name + ' ' : ''}拼船團長，已確認幫你留咗 ${booking.seats} 個位${totalFee}：`,
      `日期：${dateLine}`,
      `上船地點：${locText}`
    ];
    if (detail.kind === 'boat_direct') {
      if (tpl.payment) {
        lines.push(`訂金資料：${tpl.payment}`);
      } else {
        lines.push('訂金安排：請於 24 小時內回覆確認並安排訂金留位，逾時會釋放位數俾其他釣友。');
      }
      if (tpl.meeting) lines.push(`集合提示：${tpl.meeting}`);
    } else {
      lines.push('聯絡安排：請於 24 小時內回覆確認上船時間及集合細節。');
    }
    return lines.join('\n');
  }

  function buildReminderWaMessage(detail, mode, customText) {
    const dateLine = formatTripDate(detail.trip_date, detail.time_range);
    const locText = formatLocation(detail.pier, detail.region);
    const tpl = effectiveTemplate(detail);
    const hostRole = detail.kind === 'boat_direct' ? '船家' : '團長';
    if (mode === 'carpool_reschedule') {
      return `【拼船改期／天氣通知】\n日期：${dateLine}\n上船地點：${locText}\n說明：${customText || `因天文台天氣／風浪關係，今次出海需要改期或取消，請聯絡${hostRole}安排改期或退訂。`}`;
    }
    return `【出海集合提醒】\n日期：${dateLine}\n上船地點：${locText}\n提示：${customText || tpl.meeting || '請提早 15 分鐘到碼頭集合，帶齊防曬、暈浪丸同足夠飲用水，祝大豐收！'}`;
  }

  function buildCaptainInquiryWaMessage(item) {
    const dateLine = formatTripDate(item.trip_date, item.time_range);
    const boatName = item.merchant_name || '船家';
    return `你好 ${item.host_name || '釣友'}！我係「釣港 FishPort」${boatName}，見到你正喺釣港夾緊 ${dateLine}（目標 ${item.total_seats} 位）嘅船。當日暫時有期，如果要留船可以同我確認下人數同落訂安排。`;
  }

  function buildRosterText(detail, confirmed) {
    const dateLine = formatTripDate(detail.trip_date, detail.time_range);
    const locText = formatLocation(detail.pier, detail.region);
    const paidSeats = confirmed.filter(b => b.deposit_paid).reduce((s, b) => s + Number(b.seats || 0), 0);
    const lines = [
      `【出船名單】${detail.merchant_name || detail.pier}`,
      `日期：${dateLine}`,
      `上船地點：${locText}`,
      `人數：已報 ${detail.booked_seats} / ${detail.total_seats} 位（已有 ${detail.external_booked_seats} 位 ＋ App ${detail.confirmed_seats} 位）`
    ];
    if (confirmed.length) {
      lines.push(`收訂：App 已收訂 ${paidSeats} 位`);
    }
    lines.push('--------------------');
    if (!confirmed.length) {
      lines.push('暫未有 App 內已確認團員');
    } else {
      confirmed.forEach((b, i) => {
        const payTag = b.deposit_paid ? '已收訂' : '未收訂';
        const contact = b.whatsapp ? ` · ${b.whatsapp}` : '';
        lines.push(`${i + 1}. ${b.applicant_name}（${b.seats}位）${payTag}${contact}${b.note ? '｜' + b.note : ''}`);
      });
    }
    return lines.join('\n');
  }

  function getDialog() {
    let dlg = document.getElementById('cp-dialog');
    if (!dlg) {
      dlg = document.createElement('dialog');
      dlg.id = 'cp-dialog';
      dlg.className = 'ui-glass-card com-dialog cp-dialog';
      dlg.addEventListener('click', e => {
        if (e.target === dlg) dlg.close();
      });
      document.body.append(dlg);
    }
    dlg.onclick = null;
    dlg.classList.remove('is-invite', 'is-template', 'is-promo', 'is-detail');
    return dlg;
  }

  function closeDialog() {
    const dlg = document.getElementById('cp-dialog');
    if (dlg && dlg.open) dlg.close();
  }

  function showDialog(dlg) {
    if (!dlg) return;
    if (!dlg.open) dlg.showModal();
    dlg.querySelector('.cp-dialog-body')?.scrollTo?.(0, 0);
  }

  function syncTabPendingDot(items) {
    const tabBtn = document.querySelector('#view-community .com-tabs [data-id="carpool"]');
    if (!tabBtn) return;
    const totalPending = (items || []).reduce((sum, it) => sum + (Number(it.pending_count) || 0), 0);
    const old = tabBtn.querySelector('.cp-tab-dot');
    if (totalPending > 0 && !old) {
      tabBtn.insertAdjacentHTML('beforeend', `<span class="cp-tab-dot" aria-label="${totalPending} 個待確認報名"></span>`);
    } else if (totalPending === 0 && old) {
      old.remove();
    }
  }

  function statusPillHtml(item) {
    if (item.status === 'cancelled') return '<span class="cp-pill cp-pill-cancelled">已取消</span>';
    if (item.my_booking?.status === 'confirmed') {
      return item.my_booking.deposit_paid
        ? `<span class="cp-pill cp-pill-confirmed">✓ 已收訂（${item.my_booking.seats} 位）</span>`
        : `<span class="cp-pill cp-pill-confirmed">✓ 已確認（${item.my_booking.seats} 位）</span>`;
    }
    if (item.my_booking?.status === 'pending') return `<span class="cp-pill cp-pill-pending">待確認（${item.my_booking.seats} 位）</span>`;
    if (item.status === 'full' || item.remaining_seats <= 0) return '<span class="cp-pill cp-pill-full">已滿員</span>';
    return `<span class="cp-pill cp-pill-open">仲差 <strong class="cp-rem-num">${item.remaining_seats}</strong> 位</span>`;
  }

  function buildTripDetailParts(item) {
    const isBoat = item.kind === 'boat_direct';
    const isCharterSplit = !isBoat && item.share_type === 'charter_split';
    const isFull = item.status === 'full' || item.remaining_seats <= 0;
    const isCancelled = item.status === 'cancelled';
    const total = Math.max(1, Number(item.total_seats) || 1);
    const booked = Math.min(total, Math.max(0, Number(item.booked_seats) || 0));
    const extSeats = Math.min(total, Math.max(0, Number(item.external_booked_seats) || 0));
    const inAppSeats = item.confirmed_seats != null
      ? Math.max(0, Number(item.confirmed_seats) || 0)
      : Math.max(0, booked - extSeats);
    const remaining = Math.max(0, Number(item.remaining_seats ?? (total - booked)) || 0);
    const pct = Math.min(100, Math.round((booked / total) * 100));
    const dateLine = formatTripDate(item.trip_date, item.time_range);
    const locText = formatLocation(item.pier, item.region);
    const priceHtml = formatPriceHtml(item.price_per_person, item.price_note, item.total_seats, item.kind, 'detail');
    const waMsg = `你好！我喺「釣港 FishPort」見到 ${item.trip_date} ${locText} 嘅拼船團，想聯絡確認留位同訂金細節。`;

    let actions = '';
    let extraNote = '';
    if (item.can_manage && isCancelled) {
      if (item.cancel_reason) {
        extraNote = `<p class="cp-cancel-note">取消原因：${esc(item.cancel_reason)}</p>`;
      }
      actions = `
        <button type="button" class="btn btn-outline cp-btn" data-cp-action="manage" data-id="${esc(item.id)}">查看名單</button>
        <button type="button" class="btn btn-outline cp-btn cp-hide-cancel-btn" data-cp-action="hide-cancelled" data-id="${esc(item.id)}">隱藏此記錄</button>
      `;
    } else if (item.can_manage) {
      const pendingBadge = item.pending_count > 0 ? `<span class="cp-btn-badge">${item.pending_count}</span>` : '';
      actions = `
        <button type="button" class="btn btn-primary cp-btn" data-cp-action="manage" data-id="${esc(item.id)}">管理名單${pendingBadge}</button>
        <button type="button" class="btn btn-outline cp-btn" data-cp-action="promo" data-id="${esc(item.id)}">招客文</button>
      `;
    } else if (isCancelled) {
      actions = `<span class="cp-cancel-note">${esc(item.cancel_reason || '此團已由團長取消')}</span>`;
    } else if (item.my_booking?.status === 'confirmed') {
      const href = waHref(item.host_whatsapp, waMsg);
      extraNote = item.my_booking.deposit_paid
        ? '<p class="cp-24h-note">團長已標記收到訂金，準時碼頭集合，祝出海大豐收。</p>'
        : (isBoat
          ? '<p class="cp-24h-note">已確認留位，請於 24 小時內 WhatsApp 聯絡船家落訂確認，逾時船家有權釋放位數。</p>'
          : '<p class="cp-24h-note">已確認留位，請於 24 小時內 WhatsApp 聯絡團長確認上船細節，逾時團長有權釋放位數。</p>');
      actions = `
        ${href ? `<a class="btn btn-primary cp-btn cp-wa-btn" href="${esc(href)}" target="_blank" rel="noopener">WhatsApp 團長</a>` : '<span class="cp-muted-note">聯絡方式已過期隱藏</span>'}
        <button type="button" class="btn btn-outline cp-btn" data-cp-action="withdraw" data-booking-id="${esc(item.my_booking.id)}" data-confirmed="1">退出此團</button>
      `;
    } else if (item.my_booking?.status === 'pending') {
      actions = `
        <button type="button" class="btn btn-outline cp-btn" data-cp-action="withdraw" data-booking-id="${esc(item.my_booking.id)}" data-confirmed="0">撤回申請</button>
      `;
    } else if (item.booking_mode === 'whatsapp_direct') {
      const href = waHref(item.host_whatsapp, waMsg);
      actions = !isFull && href
        ? `<a class="btn btn-primary cp-btn cp-wa-btn" href="${esc(href)}" target="_blank" rel="noopener">WhatsApp 聯絡船家</a>`
        : '<span class="cp-muted-note">此船家團已滿員</span>';
    } else if (!isFull) {
      actions = `<button type="button" class="btn btn-primary cp-btn" data-cp-action="apply" data-id="${esc(item.id)}">申請加入（選 1–2 位）</button>`;
    } else {
      actions = '<span class="cp-muted-note">此團已滿員</span>';
    }

    if (isBoat && item.merchant_id && !isCancelled) {
      actions += `
        <button type="button" class="btn btn-outline cp-btn cp-boat-page-btn" data-cp-action="open-boat-detail" data-merchant-id="${esc(item.merchant_id)}">船家專頁</button>
      `;
    }

    const reportBtn = !item.can_manage && !isCancelled
      ? `<button type="button" class="cp-icon-link" data-cp-action="report" data-id="${esc(item.id)}" aria-label="檢舉呢個拼船團">檢舉</button>`
      : '';

    const subBadge = isCharterSplit
      ? '<span class="cp-badge-sub">租艇均分</span>'
      : (item.merchant_name ? `<span class="cp-merchant-tag">${esc(item.merchant_name)}</span>` : '');

    const bookedStatusBadge = !isBoat && !isCancelled
      ? (item.boat_booked_status === 'pending_confirm'
        ? '<span class="cp-book-tag is-pending">湊夠人先訂船</span>'
        : '<span class="cp-book-tag is-booked">✓ 已留位</span>')
      : '';

    let availabilityBanner = '';
    if (!isBoat && !isCancelled) {
      if (item.captain_availability === 'full') {
        availabilityBanner = '<p class="cp-avail-banner is-full" role="status">船家提示：該日已滿／暫未有船，請團長確認改期（成行前請勿過數）</p>';
      } else if (item.captain_availability === 'available') {
        availabilityBanner = '<p class="cp-avail-banner is-avail" role="status">✓ 船家已覆：當日暫時有期，可聯絡船家確認留位</p>';
      } else if (item.boat_booked_status === 'pending_confirm') {
        availabilityBanner = '<p class="cp-avail-banner is-pending">提示：湊夠人後再同船家確認檔期，成行前請勿過數。</p>';
      }
    }

    const captainInquiryStrip = (!isBoat && !isCancelled && item.is_target_captain)
      ? `<div class="cp-captain-inquiry">
          <div class="cp-captain-inquiry-head">
            <span>釣友正夾你嘅船${item.merchant_name ? '（' + esc(item.merchant_name) + '）' : ''}</span>
            <small>${item.captain_availability === 'available' ? '已回覆：有期' : (item.captain_availability === 'full' ? '已回覆：已滿' : '待確認檔期')}</small>
          </div>
          <div class="cp-captain-inquiry-actions">
            <button type="button" class="btn btn-primary cp-btn cp-btn-sm cp-wa-btn" data-cp-action="captain-avail" data-id="${esc(item.id)}">✓ 當日有期 · WhatsApp 團長</button>
            <button type="button" class="btn btn-outline cp-btn cp-btn-sm cp-danger-btn" data-cp-action="captain-full" data-id="${esc(item.id)}">當日已滿 · 提醒改期</button>
          </div>
        </div>`
      : '';

    const progressHtml = (isCancelled && item.can_manage)
      ? ''
      : `<div class="cp-progress-wrap" aria-label="報名進度">
        <div class="cp-progress-head">
          <span>已報 <strong>${booked} / ${total}</strong> 位${item.can_manage && item.deposit_paid_seats > 0 ? `（${item.deposit_paid_seats} 位已收訂）` : ''}</span>
          ${isCancelled ? '' : `<span>${isFull ? '已滿員' : `仲差 <strong class="cp-rem-num">${remaining}</strong> 位`}</span>`}
        </div>
        <div class="cp-progress-track"><span class="cp-progress-fill" style="width:${pct}%"></span></div>
      </div>`;

    return {
      isBoat, isCharterSplit, isFull, isCancelled, total, extSeats, inAppSeats, remaining,
      dateLine, locText, priceHtml,
      actions, extraNote, reportBtn, subBadge, bookedStatusBadge,
      availabilityBanner, captainInquiryStrip, progressHtml
    };
  }

  function compactCardHtml(item, highlightId) {
    const isBoat = item.kind === 'boat_direct';
    const isCharterSplit = !isBoat && item.share_type === 'charter_split';
    const dateLine = formatTripDate(item.trip_date, item.time_range);
    const dateHtml = formatTripDateHtml(item.trip_date, item.time_range);
    const locText = formatLocation(item.pier, item.region);
    const priceHtml = formatPriceHtml(item.price_per_person, item.price_note, item.total_seats, item.kind, 'compact');
    const subTag = !isBoat && isCharterSplit ? '<span class="cp-badge-sub">租艇均分</span>' : '';
    const boatNameRow = isBoat && item.merchant_name
      ? `<div class="cp-compact-boat-name">${esc(item.merchant_name)}</div>`
      : (!isBoat && item.merchant_name ? `<div class="cp-compact-boat-name is-linked">${esc(item.merchant_name)}</div>` : '');
    const alertTag = item.can_manage && item.pending_count > 0
      ? `<span class="cp-compact-alert">待確認 ${item.pending_count}</span>`
      : (!isBoat && item.is_target_captain
        ? `<span class="cp-compact-alert">${item.captain_availability === 'available' ? '已覆有期' : (item.captain_availability === 'full' ? '已覆滿額' : '待覆檔期')}</span>`
        : '');

    return `<article class="ui-glass-card cp-card cp-card-compact${isBoat ? ' is-boat-direct' : ''}${highlightId === item.id ? ' cp-highlight' : ''}" data-cp-id="${esc(item.id)}" data-cp-action="open-detail" data-id="${esc(item.id)}" role="button" tabindex="0" aria-label="查看 ${esc(item.merchant_name ? item.merchant_name + ' ' : '')}${esc(dateLine)} ${esc(locText)} 拼船詳情">
      <div class="cp-compact-top">
        ${isBoat ? verifiedBadgeHtml(item.merchant_id) : '<span class="cp-badge cp-badge-angler">釣友夾船</span>'}
        ${subTag}
        <span class="cp-spacer"></span>
        ${statusPillHtml(item)}
      </div>
      ${boatNameRow}
      <div class="cp-compact-mid">
        <h3 class="cp-compact-date">${dateHtml}</h3>
        ${alertTag}
      </div>
      <div class="cp-compact-bot">
        <span class="cp-compact-loc"><span class="cp-compact-loc-lbl">上船地點：</span>${esc(locText)}</span>
        <span class="cp-compact-right">
          ${priceHtml}
          <span class="cp-compact-chevron" aria-hidden="true">›</span>
        </span>
      </div>
    </article>`;
  }

  function cardHtml(item, highlightId) {
    const p = buildTripDetailParts(item);
    const hasBookingStatus = item.my_booking?.status === 'confirmed' || item.my_booking?.status === 'pending';
    const topStatusPill = (p.isFull || p.isCancelled || hasBookingStatus) ? statusPillHtml(item) : '';
    return `<article class="ui-glass-card cp-card${p.isBoat ? ' is-boat-direct' : ''}${p.isFull ? ' is-full' : ''}${p.isCancelled ? ' is-cancelled' : ''}${highlightId === item.id ? ' cp-highlight' : ''}" data-cp-id="${esc(item.id)}">
      <div class="cp-card-top">
        ${p.isBoat ? verifiedBadgeHtml(item.merchant_id) : '<span class="cp-badge cp-badge-angler">釣友夾船</span>'}
        ${p.subBadge}
        ${p.bookedStatusBadge}
        <span class="cp-spacer"></span>
        ${topStatusPill}
      </div>

      <h3 class="cp-date">${esc(p.dateLine)}</h3>

      <dl class="cp-facts">
        <div><dt>上船地點</dt><dd>${esc(p.locText)}</dd></div>
        <div><dt>價格</dt><dd>${p.priceHtml}</dd></div>
      </dl>

      ${item.notes ? `<p class="cp-notes">${esc(item.notes)}</p>` : ''}
      ${p.availabilityBanner}
      ${p.extraNote}
      ${p.progressHtml}

      <div class="cp-card-meta">
        <span>發起：${esc(item.host_name)}</span>
        ${item.my_booking?.status === 'declined' ? '<span class="cp-declined-tag">上次申請未獲確認</span>' : ''}
        ${p.reportBtn}
      </div>

      ${p.captainInquiryStrip}
      <div class="cp-actions${p.isCancelled && item.can_manage ? ' is-cancelled-host' : ''}">${p.actions}</div>
    </article>`;
  }

  function openTripDetailModal(screen, item) {
    if (!item) return;
    const p = buildTripDetailParts(item);
    const dlg = getDialog();
    dlg.classList.add('is-detail');
    const detailSubBadge = !p.isBoat && p.isCharterSplit ? '<span class="cp-badge-sub">租艇均分</span>' : '';
    const hasBookingStatus = item.my_booking?.status === 'confirmed' || item.my_booking?.status === 'pending';
    const detailStatusPill = (p.isFull || p.isCancelled || hasBookingStatus) ? statusPillHtml(item) : '';
    const detailBoatName = item.merchant_name
      ? `<div class="cp-detail-boat-name">${esc(item.merchant_name)}</div>`
      : '';
    const detailMetaInner = `${item.my_booking?.status === 'declined' ? '<span class="cp-declined-tag">上次申請未獲確認</span>' : ''}${p.reportBtn}`;

    const remainCellHtml = p.isCancelled
      ? '<span class="cp-detail-seat-cancel">已取消</span>'
      : (p.isFull
        ? '<span class="cp-detail-seat-full">已滿員</span>'
        : `<strong class="cp-rem-num">${p.remaining}</strong> 位`);

    dlg.innerHTML = `<div class="cp-form cp-detail-modal" data-cp-detail-id="${esc(item.id)}">
      <div class="cp-detail-head">
        <h2>拼船詳情</h2>
        <button type="button" class="cp-detail-close" data-close aria-label="關閉">✕</button>
      </div>
      <div class="com-dialog-body cp-dialog-body">
        <div class="cp-detail-badges">
          ${p.isBoat ? verifiedBadgeHtml(item.merchant_id) : '<span class="cp-badge cp-badge-angler">釣友夾船</span>'}
          ${detailSubBadge}
          ${p.bookedStatusBadge}
          ${detailStatusPill ? `<span class="cp-spacer"></span>${detailStatusPill}` : ''}
        </div>

        ${detailBoatName}

        <dl class="cp-detail-rows">
          <div class="cp-detail-row"><dt>出發時間</dt><dd class="cp-detail-time">${esc(p.dateLine)}</dd></div>
          <div class="cp-detail-row"><dt>上船地點</dt><dd>${esc(p.locText)}</dd></div>
          <div class="cp-detail-row"><dt>價格</dt><dd>${p.priceHtml}</dd></div>
          <div class="cp-detail-row cp-detail-seats-row">
            <div class="cp-detail-seats-grid" aria-label="人數明細">
              <div class="cp-detail-seat-cell"><span class="cp-detail-seat-lbl">總人數</span><span class="cp-detail-seat-val">${p.total} 位</span></div>
              <div class="cp-detail-seat-cell"><span class="cp-detail-seat-lbl">外來人數</span><span class="cp-detail-seat-val">${p.extSeats} 位</span></div>
              <div class="cp-detail-seat-cell"><span class="cp-detail-seat-lbl">釣港人數</span><span class="cp-detail-seat-val">${p.inAppSeats} 位</span></div>
              <div class="cp-detail-seat-cell is-remain"><span class="cp-detail-seat-lbl">仲差位數</span><span class="cp-detail-seat-val">${remainCellHtml}</span></div>
            </div>
          </div>
          ${item.notes ? `<div class="cp-detail-row"><dt>備註</dt><dd class="cp-detail-note">${esc(item.notes)}</dd></div>` : ''}
        </dl>

        ${p.availabilityBanner}
        ${p.extraNote}

        ${detailMetaInner ? `<div class="cp-detail-meta">${detailMetaInner}</div>` : ''}

        ${p.captainInquiryStrip}
        <p class="cp-anti-scam cp-detail-disclaimer">免責聲明：釣港僅提供拼船資訊配對，不參與任何收費、船隻營運或海事安排；出海安全、合規及訂金安排由發起人與參與者自行負責。</p>
      </div>
      <div class="com-dialog-actions cp-detail-actions">
        ${p.actions}
      </div>
    </div>`;

    dlg.querySelector('[data-close]').onclick = () => dlg.close();
    dlg.onclick = e => {
      if (e.target === dlg) { dlg.close(); return; }
      const btn = e.target.closest('button[data-cp-action]');
      if (!btn || btn.disabled) return;
      const action = btn.dataset.cpAction;
      if (action === 'open-boat-detail') {
        const mid = btn.dataset.merchantId;
        dlg.close();
        if (mid && window.merchantsLib?.openBoat) window.merchantsLib.openBoat(mid);
        else if (typeof window.switchView === 'function') window.switchView('shops');
        return;
      }
      if (action === 'apply') { openApplyModal(screen, item); return; }
      if (action === 'manage') { openManageModal(screen, item.id); return; }
      if (action === 'promo') { openPromoModal(item, false); return; }
      if (action === 'report') { openReportModal(item); return; }
      if (action === 'hide-cancelled') {
        hideCancelledTrip(item.id);
        dlg.close();
        toast('已隱藏此取消記錄');
        loadList(screen);
        return;
      }
      if (action === 'withdraw') {
        dlg.close();
        handleWithdraw(screen, btn.dataset.bookingId, btn.dataset.confirmed === '1', btn);
        return;
      }
      if (action === 'captain-avail' || action === 'captain-full') {
        handleCaptainInquiryResponse(screen, item, action === 'captain-avail' ? 'available' : 'full', btn)
          .then(() => {
            const updated = screen?.items?.find(x => x.id === item.id);
            if (updated && dlg.open) openTripDetailModal(screen, updated);
          });
      }
    };

    showDialog(dlg);
  }

  function captainStatsHtml(b) {
    if (!b) return '<span class="cp-stat-pill is-new">新進駐認證船家</span>';
    const monthlyTrips = Number(b.monthly_completed_trips) || 0;
    const completed = Number(b.completed_trips) || 0;
    const served = Number(b.served_anglers) || 0;
    const rank = topCaptainRanks.get(b.id) || 0;
    if (monthlyTrips >= 1 || completed >= 1) {
      const pills = [];
      if (monthlyTrips >= 1) {
        pills.push(`<span class="cp-stat-pill is-monthly${rank ? ` is-rank-${rank}` : ''}">本月成團 ${monthlyTrips} 次</span>`);
      }
      if (completed >= 1) {
        pills.push(`<span class="cp-stat-pill">總成團 ${completed} 次</span>`);
        pills.push(`<span class="cp-stat-pill">總服務 ${served} 位釣友</span>`);
      }
      return pills.join('');
    }
    return '<span class="cp-stat-pill is-new">新進駐認證船家</span>';
  }

  function captainCardHtml(b) {
    const openTrips = Number(b.open_trips) || 0;
    const statsHtml = captainStatsHtml(b);
    const locText = formatLocation(b.pier, b.region);

    return `<article class="ui-glass-card cp-card cp-captain-card" data-captain-id="${esc(b.id)}">
      <div class="cp-card-top">
        ${verifiedBadgeHtml(b.id)}
        <span class="cp-spacer"></span>
        ${openTrips > 0
          ? `<span class="cp-pill cp-pill-open">招募中 ${openTrips} 團</span>`
          : '<span class="cp-pill cp-pill-full">暫未開團</span>'}
      </div>

      <h3 class="cp-date">${esc(b.name)}</h3>
      <dl class="cp-facts cp-captain-facts">
        <div><dt>上船地點</dt><dd>${esc(locText)}</dd></div>
        ${b.price_from != null && b.price_from > 0 ? `<div><dt>價格</dt><dd>參考價約 $${HK_NUM.format(b.price_from)}/位</dd></div>` : ''}
        ${b.capacity != null && b.capacity > 0 ? `<div><dt>人數</dt><dd>可坐 ${b.capacity} 人</dd></div>` : ''}
      </dl>

      <div class="cp-stats-row">${statsHtml}</div>

      <div class="cp-actions">
        ${openTrips > 0
          ? `<button type="button" class="btn btn-primary cp-btn" data-cp-action="filter-captain" data-merchant-id="${esc(b.id)}" data-merchant-name="${esc(b.name)}">睇招募中嘅團（${openTrips}）</button>`
          : '<span class="cp-muted-note">可入專頁聯絡預約或包船</span>'}
        <button type="button" class="btn btn-outline cp-btn" data-cp-action="open-boat-detail" data-merchant-id="${esc(b.id)}">船家專頁 ›</button>
      </div>
    </article>`;
  }

  function syncRepostVisibility(screen) {
    const slot = screen.container.querySelector('.cp-repost-slot');
    if (!slot) return;
    slot.hidden = !screen.lastTrip || screen.filter === 'captains';
  }

  function syncFilterButtons(screen) {
    screen.container.querySelectorAll('button[data-cp-filter]').forEach(btn => {
      const active = btn.dataset.cpFilter === screen.filter;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
  }

  function syncFilterControls(screen) {
    const typeSel = screen.container.querySelector('.cp-type-select');
    const regionSel = screen.container.querySelector('.cp-region-select');
    const isCaptains = screen.filter === 'captains';
    if (typeSel) typeSel.hidden = isCaptains;
    if (regionSel) regionSel.hidden = !isCaptains;
  }

  function matchesTripType(item, tripType) {
    if (!tripType) return true;
    if (tripType === 'boat_direct') return item.kind === 'boat_direct';
    if (tripType === 'charter_split') return item.kind !== 'boat_direct' && item.share_type === 'charter_split';
    if (tripType === 'boat_join') return item.kind !== 'boat_direct' && item.share_type !== 'charter_split';
    return true;
  }

  function matchesRegionFilter(itemRegion, selected) {
    if (!selected) return true;
    const text = String(itemRegion || '').trim();
    if (selected === REGION_OTHER) {
      return !getRegions().some(r => text.includes(r));
    }
    return text.includes(selected);
  }

  async function renderTab(container, opts = {}) {
    if (!container) return;
    const rawFilter = opts.filter || pendingFilter || 'all';
    const normFilter = ['all', 'captains', 'mine'].includes(rawFilter) ? rawFilter : 'all';
    const screen = {
      container,
      filter: normFilter, // all | captains | mine
      tripType: opts.tripType || '', // '' | boat_direct | charter_split | boat_join
      region: opts.region || '',
      merchantFilterId: null,
      merchantFilterName: '',
      items: [],
      lastTrip: null,
      highlightId: opts.highlightId || pendingHighlightId || null
    };
    pendingHighlightId = null;
    pendingFilter = null;
    activeScreen = screen;

    const prefill = opts.prefillBoat || pendingPrefillBoat;
    pendingPrefillBoat = null;

    container.innerHTML = `
      <div class="cp-toolbar">
        <div class="cp-filters cp-filters-3" role="group" aria-label="拼船分頁">
          <button type="button" class="filter-chip ${screen.filter === 'all' ? 'active' : ''}" data-cp-filter="all" aria-pressed="${screen.filter === 'all'}">全部拼船</button>
          <button type="button" class="filter-chip ${screen.filter === 'captains' ? 'active' : ''}" data-cp-filter="captains" aria-pressed="${screen.filter === 'captains'}"><span class="cp-check-mark" aria-hidden="true">✓</span> 認證船家</button>
          <button type="button" class="filter-chip ${screen.filter === 'mine' ? 'active' : ''}" data-cp-filter="mine" aria-pressed="${screen.filter === 'mine'}">我的</button>
        </div>
        <div class="cp-controls">
          <select class="cp-type-select" aria-label="按拼船類型篩選"${screen.filter === 'captains' ? ' hidden' : ''}>
            ${TRIP_TYPE_FILTERS.map(opt => `<option value="${esc(opt.value)}"${screen.tripType === opt.value ? ' selected' : ''}>${esc(opt.label)}</option>`).join('')}
          </select>
          <select class="cp-region-select" aria-label="按地區篩選"${screen.filter === 'captains' ? '' : ' hidden'}>
            <option value="">全部地區</option>
            ${getRegionOptions().map(r => `<option value="${esc(r)}"${screen.region === r ? ' selected' : ''}>${esc(r)}</option>`).join('')}
          </select>
          <button type="button" class="btn btn-primary cp-create-btn" data-cp-action="open-create">＋ 發起拼船</button>
        </div>
        <div class="cp-repost-slot" hidden></div>
      </div>
      <div class="cp-list" role="region" aria-label="拼船列表">
        <p class="com-status" role="status">載入拼船團中…</p>
      </div>
      <p class="cp-disclaimer" role="note">拼船安全：釣港只提供資訊配對，唔代收訂金或費用；切勿向未核實身份嘅陌生人預付大額訂金。出海前請確認船隻牌照、保險、救生衣及天文台天氣信號。</p>
    `;

    container.onclick = event => handleContainerClick(event, screen);
    container.onkeydown = event => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      const card = event.target.closest('.cp-card-compact[data-cp-action="open-detail"]');
      if (!card) return;
      event.preventDefault();
      handleContainerClick(event, screen);
    };
    const typeSelect = container.querySelector('.cp-type-select');
    typeSelect.onchange = () => {
      screen.tripType = typeSelect.value;
      loadActiveView(screen);
    };
    const regionSelect = container.querySelector('.cp-region-select');
    regionSelect.onchange = () => {
      screen.region = regionSelect.value;
      loadActiveView(screen);
    };

    await Promise.all([
      loadRegions(false).then(() => syncRegionSelectOptions(regionSelect, true)),
      loadActiveView(screen),
      loadQuickRepost(screen)
    ]);

    if (prefill && screen === activeScreen && container.isConnected) {
      openCreateModal(screen, prefill);
    }
  }

  function loadActiveView(screen) {
    syncFilterControls(screen);
    syncRepostVisibility(screen);
    if (screen.filter === 'captains') return loadCaptains(screen);
    return loadList(screen);
  }

  async function loadQuickRepost(screen) {
    if (!currentUser() || screen !== activeScreen || !screen.container.isConnected) return;
    const slot = screen.container.querySelector('.cp-repost-slot');
    if (!slot) return;
    try {
      const admin = isAdmin();
      if (!admin) {
        const myBoats = await callRpc('carpool_my_merchant_boats');
        if (screen !== activeScreen || !slot.isConnected) return;
        if (!Array.isArray(myBoats) || !myBoats.length) {
          screen.lastTrip = null;
          slot.innerHTML = '';
          slot.hidden = true;
          return;
        }
      }
      const last = await callRpc('carpool_last_trip');
      if (screen !== activeScreen || !slot.isConnected) return;
      if (!last || last.kind !== 'boat_direct') {
        screen.lastTrip = null;
        slot.innerHTML = '';
        slot.hidden = true;
        return;
      }
      screen.lastTrip = last;
      slot.innerHTML = `<button type="button" class="ui-glass-card cp-quick-repost" data-cp-action="quick-repost">
        <span>
          <strong>照上次資料 3 秒開新團</strong>
          <small>${esc(formatLocation(last.pier, last.region))} · ${esc(last.time_range)} · ${esc(formatPrice(last.price_per_person, last.price_note, 'card'))}</small>
        </span>
        <span class="cp-quick-repost-cta">揀日期</span>
      </button>`;
      syncRepostVisibility(screen);
    } catch (_) {
      screen.lastTrip = null;
      slot.hidden = true;
    }
  }

  async function loadCaptains(screen) {
    if (screen !== activeScreen || !screen.container.isConnected) return;
    const listEl = screen.container.querySelector('.cp-list');
    if (!listEl) return;
    const recruitBanner = `<section class="ui-glass-card cp-recruit-banner">
      <div class="cp-recruit-copy">
        <strong>船家可申請加入認證名錄</strong>
      </div>
      <button type="button" class="btn btn-primary cp-recruit-btn" data-cp-action="captain-invite">申請認證</button>
    </section>`;
    listEl.innerHTML = recruitBanner + '<p class="com-status" role="status">載入認證船家中…</p>';

    try {
      const rows = await callRpc('carpool_verified_boats', { p_region: null });
      if (screen !== activeScreen || !listEl.isConnected) return;
      const allBoats = Array.isArray(rows) ? rows : [];
      topCaptainRanks = computeTopCaptainRanks(allBoats);
      verifiedBoatMap = new Map(allBoats.filter(b => b?.id).map(b => [b.id, b]));
      topCaptainsFetched = true;
      const boats = screen.region ? allBoats.filter(b => matchesRegionFilter(b.region, screen.region)) : allBoats;
      if (!boats.length) {
        listEl.innerHTML = recruitBanner + `<section class="ui-glass-card cp-empty">
          <p class="cp-empty-title">${screen.region ? `${esc(screen.region)} 暫未有認證船家進駐` : '首批釣港認證船家招募中'}</p>
          <p class="cp-empty-sub">每月成團前 3 名認證船家可獲金／銀／銅皇冠及大廳頭版置頂，並永久累計公開總實績。</p>
          <div class="cp-empty-actions">
            <button type="button" class="btn btn-primary" data-cp-action="captain-invite">了解認證船家</button>
            <button type="button" class="btn btn-outline" data-cp-action="go-boats">睇全港船家黃頁</button>
          </div>
        </section>`;
        return;
      }
      listEl.innerHTML = recruitBanner + boats.map(captainCardHtml).join('');
    } catch (err) {
      if (screen !== activeScreen || !listEl.isConnected) return;
      if (isSchemaMissing(err)) {
        listEl.innerHTML = recruitBanner + `<section class="ui-glass-card cp-empty">
          <p class="cp-empty-title">認證船家榜資料準備中</p>
          <p class="cp-empty-sub">測試環境請先執行 <code>migration-boat-carpool-v5.sql</code> 後再重新整理。</p>
          <div class="cp-empty-actions">
            <button type="button" class="btn btn-outline" data-cp-action="retry">再試一次</button>
          </div>
        </section>`;
        return;
      }
      listEl.innerHTML = recruitBanner + `<section class="ui-glass-card cp-empty">
        <p class="cp-empty-title">暫時載入唔到認證船家列表</p>
        <div class="cp-empty-actions">
          <button type="button" class="btn btn-primary" data-cp-action="retry">再試一次</button>
        </div>
      </section>`;
    }
  }

  async function loadList(screen) {
    if (screen !== activeScreen || !screen.container.isConnected) return;
    const listEl = screen.container.querySelector('.cp-list');
    if (!listEl) return;
    listEl.innerHTML = '<p class="com-status" role="status">載入拼船團中…</p>';

    try {
      const args = {
        p_kind: null,
        p_region: null,
        p_merchant_id: screen.filter === 'all' ? (screen.merchantFilterId || null) : null,
        p_mine: screen.filter === 'mine'
      };
      const [rows] = await Promise.all([
        callRpc('carpool_list', args),
        ensureTopCaptainLoaded(true)
      ]);
      if (screen !== activeScreen || !listEl.isConnected) return;
      screen.items = Array.isArray(rows) ? rows : [];
      syncTabPendingDot(screen.items);

      const hiddenIds = screen.filter === 'mine' ? hiddenCancelledSet() : null;
      const baseItems = hiddenIds
        ? screen.items.filter(it => !(it.status === 'cancelled' && it.can_manage && hiddenIds.has(String(it.id))))
        : screen.items.filter(it => it.status === 'open' && Number(it.remaining_seats ?? 1) > 0);
      const filteredItems = baseItems.filter(it => matchesTripType(it, screen.tripType));
      const visibleItems = screen.filter === 'all' ? sortHallTrips(filteredItems) : filteredItems;

      const merchantBar = screen.filter === 'all' && screen.merchantFilterId
        ? `<div class="cp-active-filter">
            <span>只睇認證船家：<strong>${esc(screen.merchantFilterName || '指定船家')}</strong></span>
            <button type="button" class="cp-clear-filter" data-cp-action="clear-merchant-filter">顯示全部 ✕</button>
          </div>`
        : '';

      if (!visibleItems.length) {
        const typeLabel = TRIP_TYPE_FILTERS.find(o => o.value === screen.tripType)?.label || '';
        const emptyText = screen.filter === 'mine'
          ? (typeLabel && screen.tripType ? `你暫時未有「${typeLabel}」拼船團` : '你暫時未發起或報名任何拼船團')
          : (screen.merchantFilterId
            ? `${screen.merchantFilterName || '此船家'} 暫時未有招募中嘅拼船團`
            : (typeLabel && screen.tripType ? `暫時未有招募中嘅「${typeLabel}」團` : '暫時未有進行中嘅拼船團'));
        listEl.innerHTML = merchantBar + `<section class="ui-glass-card cp-empty">
          <p class="cp-empty-title">${esc(emptyText)}</p>
          <div class="cp-empty-actions">
            <button type="button" class="btn btn-primary" data-cp-action="open-create">＋ 發起拼船</button>
            <button type="button" class="btn btn-outline" data-cp-action="go-boats">睇船家名錄</button>
          </div>
        </section>`;
        return;
      }

      listEl.innerHTML = merchantBar + visibleItems.map(it => (
        screen.filter === 'all' ? compactCardHtml(it, screen.highlightId) : cardHtml(it, screen.highlightId)
      )).join('');
      if (screen.highlightId) {
        const target = listEl.querySelector(`[data-cp-id="${CSS.escape(screen.highlightId)}"]`);
        if (target) target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        screen.highlightId = null;
      }
    } catch (err) {
      if (screen !== activeScreen || !listEl.isConnected) return;
      if (isSchemaMissing(err)) {
        listEl.innerHTML = `<section class="ui-glass-card cp-empty">
          <p class="cp-empty-title">拼船資料庫尚未啟用</p>
          <p class="cp-empty-sub">測試環境請先執行 <code>migration-boat-carpool.sql</code> 後再重新整理。</p>
          <div class="cp-empty-actions">
            <button type="button" class="btn btn-outline" data-cp-action="retry">再試一次</button>
          </div>
        </section>`;
        return;
      }
      listEl.innerHTML = `<section class="ui-glass-card cp-empty">
        <p class="cp-empty-title">暫時載入唔到拼船列表</p>
        <div class="cp-empty-actions">
          <button type="button" class="btn btn-primary" data-cp-action="retry">再試一次</button>
        </div>
      </section>`;
    }
  }

  function handleContainerClick(event, screen) {
    const filterBtn = event.target.closest('button[data-cp-filter]');
    if (filterBtn) {
      const next = filterBtn.dataset.cpFilter;
      if (next === 'mine' && !requireLogin('查看你的拼船紀錄')) return;
      if (next !== screen.filter || screen.merchantFilterId) {
        screen.filter = next;
        screen.merchantFilterId = null;
        screen.merchantFilterName = '';
        syncFilterButtons(screen);
        loadActiveView(screen);
      }
      return;
    }

    const btn = event.target.closest('[data-cp-action]');
    if (!btn || btn.disabled) return;
    const action = btn.dataset.cpAction;
    const id = btn.dataset.id || btn.dataset.cpId;

    if (action === 'open-detail') {
      const item = screen.items.find(x => x.id === id);
      if (item) openTripDetailModal(screen, item);
      return;
    }
    if (action === 'retry') { loadActiveView(screen); return; }
    if (action === 'go-boats') {
      if (typeof window.switchView === 'function') window.switchView('shops');
      return;
    }
    if (action === 'captain-invite') { openCaptainInviteModal(); return; }
    if (action === 'filter-captain') {
      screen.filter = 'all';
      screen.tripType = '';
      const typeSel = screen.container.querySelector('.cp-type-select');
      if (typeSel) typeSel.value = '';
      screen.merchantFilterId = btn.dataset.merchantId || null;
      screen.merchantFilterName = btn.dataset.merchantName || '';
      syncFilterButtons(screen);
      loadActiveView(screen);
      return;
    }
    if (action === 'clear-merchant-filter') {
      screen.merchantFilterId = null;
      screen.merchantFilterName = '';
      loadList(screen);
      return;
    }
    if (action === 'open-boat-detail') {
      const mid = btn.dataset.merchantId;
      if (mid && window.merchantsLib?.openBoat) {
        window.merchantsLib.openBoat(mid);
      } else if (typeof window.switchView === 'function') {
        window.switchView('shops');
      }
      return;
    }
    if (action === 'open-create') { openCreateModal(screen, null); return; }
    if (action === 'quick-repost') {
      if (screen.lastTrip) openQuickRepostModal(screen, screen.lastTrip);
      return;
    }
    if (action === 'apply') {
      const item = screen.items.find(x => x.id === id);
      if (item) openApplyModal(screen, item);
      return;
    }
    if (action === 'manage') { openManageModal(screen, id); return; }
    if (action === 'hide-cancelled') {
      hideCancelledTrip(id);
      toast('已隱藏此取消記錄');
      loadList(screen);
      return;
    }
    if (action === 'promo') {
      const item = screen.items.find(x => x.id === id);
      if (item) openPromoModal(item, false);
      return;
    }
    if (action === 'withdraw') {
      handleWithdraw(screen, btn.dataset.bookingId, btn.dataset.confirmed === '1', btn);
      return;
    }
    if (action === 'captain-avail' || action === 'captain-full') {
      const item = screen.items.find(x => x.id === id);
      if (item) handleCaptainInquiryResponse(screen, item, action === 'captain-avail' ? 'available' : 'full', btn);
      return;
    }
    if (action === 'report') {
      const item = screen.items.find(x => x.id === id);
      if (item) openReportModal(item);
    }
  }

  async function handleCaptainInquiryResponse(screen, item, availability, btn) {
    if (!item || !btn) return;
    btn.disabled = true;
    const preHref = availability === 'available'
      ? waHref(item.inquiry_host_whatsapp || item.host_whatsapp, buildCaptainInquiryWaMessage(item))
      : '';
    if (preHref) {
      window.open(preHref, '_blank', 'noopener');
    }
    try {
      const res = await callRpc('carpool_captain_respond_inquiry', {
        p_carpool_id: item.id,
        p_availability: availability,
        p_note: ''
      });
      if (availability === 'available') {
        if (!preHref && res?.host_whatsapp) {
          const fallbackHref = waHref(res.host_whatsapp, buildCaptainInquiryWaMessage(item));
          if (fallbackHref) window.open(fallbackHref, '_blank', 'noopener');
        }
        toast('✓ 已通知團長當日有期，並開啟 WhatsApp 聯絡留位。');
      } else {
        toast('已通知團長當日已滿，並於帖文標示改期提醒。');
      }
      await loadList(screen);
    } catch (err) {
      toast(errorMessage(err, '未能更新檔期狀態，請稍後再試。'));
      btn.disabled = false;
    }
  }

  function openCaptainInviteModal() {
    const dlg = getDialog();
    dlg.classList.add('is-invite');
    dlg.innerHTML = `<div class="cp-form">
      <h2>申請加入「<span class="cp-check-mark" aria-hidden="true">✓</span> 認證船家」名錄</h2>
      <div class="com-dialog-body cp-dialog-body">
        <ul class="cp-invite-list">
          <li>
            <strong class="cp-invite-title">認證徽章＋名錄置頂曝光</strong>
            <p class="cp-invite-desc">登上「<span class="cp-check-mark" aria-hidden="true">✓</span> 認證船家」實績名錄及船家頁優先展示；每月成團前 3 名更獲金／銀／銅皇冠徽章與拼船大廳頭版置頂。</p>
          </li>
          <li>
            <strong class="cp-invite-title">累積公開成團實績</strong>
            <p class="cp-invite-desc">即時統計每月及累計成團次數與服務釣友人數，幫新客一眼建立信心。</p>
          </li>
          <li>
            <strong class="cp-invite-title">3 秒開團＋零打字收訂</strong>
            <p class="cp-invite-desc">自動帶入碼頭人數、一鍵照上次再開團、轉數收訂模板、已收訂打剔記帳、一鍵通知全團。</p>
          </li>
        </ul>
        <div class="cp-invite-req">
          <strong class="cp-invite-req-title">加入條件</strong>
          <ul>
            <li>擁有固定出海船隻與出發碼頭，並提供實名聯絡 WhatsApp</li>
            <li>開團時清楚列明日期、上船地點與費用，天氣改期及時通知團員</li>
            <li>申請開通時確認《釣港認證船家合作及免責條款》即可上架</li>
          </ul>
        </div>
      </div>
      <div class="com-dialog-actions">
        <button type="button" class="btn btn-outline" data-close>稍後再說</button>
        <a class="btn btn-primary cp-wa-btn" href="${esc(CAPTAIN_CONTACT_URL)}" target="_blank" rel="noopener">聯絡釣港申請</a>
      </div>
    </div>`;
    dlg.querySelector('[data-close]').onclick = () => dlg.close();
    showDialog(dlg);
  }

  function openPromoModal(item, justPublished = false) {
    const text = buildPromoText(item);
    const dlg = getDialog();
    dlg.classList.add('is-promo');
    dlg.innerHTML = `<div class="cp-form">
      <h2>${justPublished ? '✓ 拼船團已發佈' : '一鍵招客宣傳文'}</h2>
      <div class="com-dialog-body cp-dialog-body">
        <pre class="cp-promo-box" id="cp-promo-preview">${esc(text)}</pre>
        <div class="cp-quick-row">
          <button type="button" class="btn btn-primary" data-cp-copy-promo>一鍵複製招客文</button>
          <a class="btn btn-primary cp-wa-btn" href="${esc(waHref('', text))}" target="_blank" rel="noopener">分享去 WhatsApp</a>
        </div>
      </div>
      <div class="com-dialog-actions">
        <button type="button" class="btn btn-outline" data-close>完成</button>
      </div>
    </div>`;
    dlg.querySelector('[data-close]').onclick = () => dlg.close();
    dlg.querySelector('[data-cp-copy-promo]').onclick = async () => {
      const ok = await copyText(text);
      toast(ok ? '已複製招客文！直接貼去 WhatsApp／FB 群就得' : '請長按上方文字複製');
    };
    if (justPublished) {
      dlg.addEventListener('close', () => {
        setTimeout(() => window.pushLib?.promptIfEligible?.('carpool_create'), 180);
      }, { once: true });
    }
    showDialog(dlg);
  }

  function openQuickRepostModal(screen, last) {
    const defaultDate = upcomingWeekendChips()[0].iso;
    const totalSeats = Math.max(2, Number(last.total_seats) || 6);
    const lastExt = Math.min(totalSeats - 1, Math.max(0, Number(last.external_booked_seats) || 0));
    const initRecruit = Math.max(1, totalSeats - lastExt);

    const dlg = getDialog();
    dlg.innerHTML = `<form class="cp-form">
      <h2>3 秒照上次開新團</h2>
      <div class="com-dialog-body cp-dialog-body">
        <div class="cp-summary-box">
          <strong>${last.kind === 'boat_direct' ? '<span class="cp-check-mark" aria-hidden="true">✓</span> 認證船家' : '釣友夾船'}${last.merchant_name ? ' · ' + esc(last.merchant_name) : ''}</strong>
          <span>上船地點：${esc(formatLocation(last.pier, last.region))}</span>
          <span>時間：${esc(last.time_range)}</span>
          <span>價格：${esc(formatPrice(last.price_per_person, last.price_note, 'card', totalSeats, last.kind))}</span>
          <span>人數：全船 ${totalSeats} 位</span>
        </div>

        ${renderDatePickerField(defaultDate, '揀新出發日期 *（未來 14 日內）')}

        <div class="cp-stepper-card">
          <div class="cp-stepper-label">
            <strong>招募人數</strong>
            <small id="cp-repost-sub">全船 ${totalSeats} 位 · 已有 ${totalSeats - initRecruit} 位</small>
          </div>
          <div class="cp-stepper">
            <button type="button" class="cp-step-btn" data-step="-1"${initRecruit <= 1 ? ' disabled' : ''} aria-label="減少招募人數">−</button>
            <span class="cp-step-val" id="cp-repost-recruit">${initRecruit}</span>
            <button type="button" class="cp-step-btn" data-step="1"${initRecruit >= totalSeats ? ' disabled' : ''} aria-label="增加招募人數">＋</button>
          </div>
          <input type="hidden" name="recruit_seats" value="${initRecruit}">
        </div>
        <p class="cp-anti-scam">免責聲明：發佈即表示同意釣港僅提供資訊配對，不參與收費、船隻營運或海事安排；出海安全、合規及一切費用由發起人與參與者自行負責。</p>
        <p class="com-error" role="alert"></p>
      </div>
      <div class="com-dialog-actions">
        <button type="button" class="btn btn-outline" data-close>取消</button>
        <button type="submit" class="btn btn-primary">立即發佈</button>
      </div>
    </form>`;

    const form = dlg.querySelector('form');
    wireDatePicker(form);
    const errEl = form.querySelector('.com-error');
    const recruitInput = form.elements.recruit_seats;
    const recruitValEl = dlg.querySelector('#cp-repost-recruit');
    const subEl = dlg.querySelector('#cp-repost-sub');
    const minusBtn = form.querySelector('[data-step="-1"]');
    const plusBtn = form.querySelector('[data-step="1"]');
    form.querySelector('[data-close]').onclick = () => dlg.close();
    form.querySelectorAll('[data-step]').forEach(btn => {
      btn.onclick = () => {
        const next = Math.min(totalSeats, Math.max(1, (parseInt(recruitInput.value, 10) || 1) + parseInt(btn.dataset.step, 10)));
        recruitInput.value = String(next);
        recruitValEl.textContent = String(next);
        if (subEl) subEl.textContent = `全船 ${totalSeats} 位 · 已有 ${totalSeats - next} 位`;
        if (minusBtn) minusBtn.disabled = next <= 1;
        if (plusBtn) plusBtn.disabled = next >= totalSeats;
      };
    });

    form.onsubmit = async e => {
      e.preventDefault();
      errEl.textContent = '';
      const tripDate = form.elements.trip_date.value;
      if (tripDate > todayHkIso(14)) {
        errEl.textContent = ERRORS.CARPOOL_BAD_DATE;
        return;
      }
      const submitBtn = form.querySelector('[type="submit"]');
      submitBtn.disabled = true;
      try {
        const recruit = Math.min(totalSeats, Math.max(1, parseInt(recruitInput.value, 10) || 1));
        const ext = Math.max(0, totalSeats - recruit);
        const newId = await callRpc('carpool_create', {
          p_kind: last.kind,
          p_trip_date: tripDate,
          p_time_range: last.time_range,
          p_region: last.region,
          p_pier: last.pier,
          p_method: '',
          p_price_per_person: Number(last.price_per_person) || 0,
          p_price_note: last.price_note || '',
          p_total_seats: totalSeats,
          p_external_booked_seats: ext,
          p_whatsapp: last.whatsapp || savedWa(),
          p_notes: last.notes || '',
          p_merchant_id: last.merchant_id || null,
          p_booking_mode: last.booking_mode || 'in_app',
          p_share_type: last.share_type || 'boat_join',
          p_boat_booked_status: 'booked'
        });
        dlg.close();
        toast('✓ 3 秒開團成功！');
        if (screen) {
          screen.highlightId = newId;
          await Promise.all([loadList(screen), loadQuickRepost(screen)]);
        }
        openPromoModal({
          ...last,
          id: newId,
          trip_date: tripDate,
          total_seats: totalSeats,
          external_booked_seats: ext,
          booked_seats: ext,
          remaining_seats: recruit
        }, true);
      } catch (err) {
        const msg = errorMessage(err, '未能開團，請再試。');
        if (isQuotaError(err)) {
          errEl.textContent = '';
          showLimitPopup(dlg, msg);
        } else {
          errEl.textContent = msg;
          errEl.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
        }
        submitBtn.disabled = false;
      }
    };

    showDialog(dlg);
  }

  async function openCreateModal(screen, prefillBoat) {
    if (!requireLogin('發起拼船')) return;
    let myBoats = [];
    const [boatsRes] = await Promise.all([
      callRpc('carpool_my_merchant_boats').catch(() => []),
      loadRegions(true)
    ]);
    if (Array.isArray(boatsRes)) myBoats = boatsRes;

    const admin = isAdmin();
    const isVerifiedCaptain = !admin && myBoats.length > 0;
    const canBoatDirect = admin || isVerifiedCaptain;
    const singleLockedBoat = isVerifiedCaptain && myBoats.length === 1 ? myBoats[0] : null;
    const prefillIsOwnBoat = !!(prefillBoat && myBoats.some(b => b.id === prefillBoat.id));
    const defaultKind = prefillBoat
      ? (isVerifiedCaptain && prefillIsOwnBoat ? 'boat_direct' : 'angler_share')
      : (isVerifiedCaptain ? 'boat_direct' : 'angler_share');
    const initialBoat = prefillBoat || singleLockedBoat || (defaultKind === 'boat_direct' && myBoats[0]) || null;
    const initShareType = prefillBoat?.id ? 'boat_join' : 'charter_split';
    const initBookedStatus = 'pending_confirm';
    const initIsSplit = defaultKind === 'angler_share';

    const regionsNow = getRegions();
    const regionOptsNow = getRegionOptions();
    const prefillPier = initialBoat?.departure_pier?.trim() || initialBoat?.departure?.trim() || initialBoat?.pier?.trim() || '';
    const rawInitRegion = String(initialBoat?.region || '').trim();
    const prefillRegion = !rawInitRegion
      ? (regionsNow[0] || '西貢')
      : (regionsNow.includes(rawInitRegion) ? rawInitRegion : REGION_OTHER);
    const prefillCustomRegion = prefillRegion === REGION_OTHER ? rawInitRegion : '';
    const prefillTotal = initialBoat?.capacity != null ? Math.min(30, Math.max(2, Number(initialBoat.capacity))) : 6;
    const prefillAnglerTotal = prefillBoat?.capacity != null ? Math.min(20, Math.max(2, Number(prefillBoat.capacity))) : 4;
    const prefillPrice = initialBoat?.price_from != null && Number(initialBoat.price_from) > 0
      ? String(initIsSplit ? Number(initialBoat.price_from) * prefillAnglerTotal : Number(initialBoat.price_from))
      : '';
    const prefillPriceNote = initIsSplit ? '除人數' : '';
    const prefillNotes = prefillBoat?.name && defaultKind === 'angler_share' ? `預定船家：${prefillBoat.name}` : '';
    const weekendChips = upcomingWeekendChips();
    const { start: initStart, end: initEnd } = splitTimeRange('07:00–16:00');
    const modalHeading = defaultKind === 'boat_direct' && isVerifiedCaptain
      ? '發起拼船 · <span class="cp-check-mark" aria-hidden="true">✓</span> 認證船家'
      : '發起拼船';

    function seatOptionsHtml(totalSeats, minVal, selectedVal) {
      const maxVal = Math.max(minVal, totalSeats - 1);
      const clamped = Math.max(minVal, Math.min(maxVal, selectedVal));
      let html = '';
      for (let i = minVal; i <= maxVal; i += 1) {
        html += `<option value="${i}"${i === clamped ? ' selected' : ''}>${i} 位</option>`;
      }
      return html;
    }

    const dlg = getDialog();
    dlg.innerHTML = `<form class="cp-form">
      <h2>${modalHeading}</h2>
      <div class="com-dialog-body cp-dialog-body">
        ${admin ? `
        <div class="cp-field">
          <span class="cp-label">發佈身分（管理員切換）</span>
          <div class="cp-seg-mini" role="group" aria-label="發佈身分">
            <button type="button" class="filter-chip ${defaultKind === 'angler_share' ? 'active' : ''}" data-kind-opt="angler_share">釣友夾船</button>
            <button type="button" class="filter-chip ${defaultKind === 'boat_direct' ? 'active' : ''}" data-kind-opt="boat_direct"><span class="cp-check-mark" aria-hidden="true">✓</span> 認證船家</button>
          </div>
          <input type="hidden" name="kind" value="${defaultKind}">
        </div>
        ` : `<input type="hidden" name="kind" value="${defaultKind}">`}

        <!-- ✓ 認證船家區塊（自動按認證船家帳號載入） -->
        <div class="cp-section" data-cp-block="boat"${defaultKind === 'boat_direct' ? '' : ' hidden'}>
          ${singleLockedBoat ? `
            <div class="cp-boat-locked">
              <span>${esc(singleLockedBoat.name)}（${esc(singleLockedBoat.region)}）</span>
              <small><span class="cp-check-mark" aria-hidden="true">✓</span> 認證船家</small>
            </div>
            <input type="hidden" name="merchant_id" value="${esc(singleLockedBoat.id)}">
          ` : (canBoatDirect ? `
            <label class="cp-field">
              <span class="cp-label">選擇認證船家（自動帶入資料）</span>
              <select name="merchant_id">
                <option value="">— 選擇船家 —</option>
                ${myBoats.map(b => `<option value="${esc(b.id)}"${initialBoat?.id === b.id ? ' selected' : ''}>${esc(b.name)}（${esc(b.region)}）</option>`).join('')}
              </select>
            </label>
          ` : '')}
          ${admin ? `
            <label class="cp-field">
              <span class="cp-label">報名方式（管理員選項）</span>
              <select name="booking_mode">
                <option value="in_app">App 內申請 → 團長確認後交換 WhatsApp</option>
                <option value="whatsapp_direct">一撳直連船家 WhatsApp（代未綁定船家發團）</option>
              </select>
            </label>
          ` : ''}
        </div>

        <!-- 釣友夾船極簡區塊（流浮山租艇均分 / 約腳搵船） -->
        <div class="cp-section" data-cp-block="angler"${defaultKind === 'angler_share' ? '' : ' hidden'}>
          ${prefillBoat?.id ? `
            <div class="cp-boat-locked">
              <span>夾緊船家：${esc(prefillBoat.name)}</span>
              <small>發佈後即時通知船家確認檔期</small>
            </div>
          ` : ''}
          <div class="cp-field">
            <span class="cp-label">夾船類型</span>
            <div class="cp-seg-mini" role="group" aria-label="夾船類型">
              <button type="button" class="filter-chip ${initShareType === 'charter_split' ? 'active' : ''}" data-share-opt="charter_split">租艇均分</button>
              <button type="button" class="filter-chip ${initShareType === 'boat_join' ? 'active' : ''}" data-share-opt="boat_join">約腳搵船</button>
            </div>
            <input type="hidden" name="share_type" value="${initShareType}">
          </div>
          <div class="cp-field">
            <span class="cp-label">留位狀態 *</span>
            <div class="cp-seg-mini" role="group" aria-label="留位狀態">
              <button type="button" class="filter-chip ${initBookedStatus === 'booked' ? 'active' : ''}" data-booked-opt="booked">✓ 已向船家訂位</button>
              <button type="button" class="filter-chip ${initBookedStatus === 'pending_confirm' ? 'active' : ''}" data-booked-opt="pending_confirm">湊夠人先訂船</button>
            </div>
            <input type="hidden" name="boat_booked_status" value="${initBookedStatus}">
          </div>
        </div>

        <!-- 出發日期（自製 14 日內迷你日曆，超過 14 日灰顯唔俾揀） -->
        ${renderDatePickerField(weekendChips[0].iso, '出發日期 *（未來 14 日內）')}

        <!-- 出發時間（原生滾輪選擇） -->
        <div class="cp-field">
          <span class="cp-label">出發時間 *</span>
          <div class="cp-time-row">
            <select name="start_time" aria-label="開始時間">
              ${TIME_OPTIONS.map(t => `<option value="${t}"${t === initStart ? ' selected' : ''}>${t}</option>`).join('')}
            </select>
            <span class="cp-time-sep">至</span>
            <select name="end_time" aria-label="結束時間">
              ${TIME_OPTIONS.map(t => `<option value="${t}"${t === initEnd ? ' selected' : ''}>${t}</option>`).join('')}
            </select>
          </div>
        </div>

        <div class="cp-row-2">
          <label class="cp-field">
            <span class="cp-label">地區 *</span>
            <select name="region" required>
              ${regionOptsNow.map(r => `<option value="${esc(r)}"${r === prefillRegion ? ' selected' : ''}>${esc(r)}</option>`).join('')}
            </select>
          </label>
          <label class="cp-field">
            <span class="cp-label" id="cp-pier-label">${defaultKind === 'boat_direct' ? '上船地點（碼頭）*' : '上船地點／碼頭 *'}</span>
            <input type="text" name="pier" required maxlength="60" value="${esc(prefillPier)}" placeholder="${defaultKind === 'boat_direct' ? '例：西貢公眾碼頭' : '例：流浮山租細艇'}">
          </label>
        </div>

        <label class="cp-field" data-cp-block="region-custom"${prefillRegion === REGION_OTHER ? '' : ' hidden'}>
          <span class="cp-label">自訂地區 *</span>
          <input type="text" name="region_custom" maxlength="30" value="${esc(prefillCustomRegion)}"${prefillRegion === REGION_OTHER ? ' required' : ''} placeholder="例：香港仔、屯門、東涌">
        </label>

        <div class="cp-row-2">
          <label class="cp-field">
            <span class="cp-label" id="cp-price-label">${initIsSplit ? '全船總費用（HKD）*' : '人均預計費用（HKD）*'}</span>
            <input type="number" name="price_per_person" required min="0" max="50000" step="10" value="${esc(prefillPrice)}" placeholder="${initIsSplit ? '例：1200' : '例：450'}">
          </label>
          <label class="cp-field">
            <span class="cp-label">費用說明（選填）</span>
            <input type="text" name="price_note" maxlength="40" value="${esc(prefillPriceNote)}" placeholder="例：除人數／包生蝦">
          </label>
        </div>

        <!-- 認證船家人數設定（全船總人數 ＋ 已有 ＋ 自動計算仲差） -->
        <div class="cp-row-3" data-cp-block="boat-seats"${defaultKind === 'boat_direct' ? '' : ' hidden'}>
          <label class="cp-field">
            <span class="cp-label">全船總人數 *</span>
            <input type="number" name="total_seats" min="2" max="30" value="${prefillTotal}">
          </label>
          <label class="cp-field">
            <span class="cp-label">已有 *</span>
            <select name="external_booked_seats" aria-label="已有人數">
              ${seatOptionsHtml(prefillTotal, 0, 0)}
            </select>
          </label>
          <div class="cp-field">
            <span class="cp-label">仲差</span>
            <div class="cp-readonly-val" aria-live="polite"><strong id="cp-boat-need">${prefillTotal}</strong> 位</div>
          </div>
        </div>

        <!-- 釣友夾船人數設定（全船總人數 ＋ 已有下拉選單 ＋ 自動計算仲差） -->
        <div class="cp-row-3" data-cp-block="angler-seats"${defaultKind === 'angler_share' ? '' : ' hidden'}>
          <label class="cp-field">
            <span class="cp-label">全船總人數 *</span>
            <input type="number" name="angler_total_seats" min="2" max="20" value="${prefillAnglerTotal}">
          </label>
          <label class="cp-field">
            <span class="cp-label">已有 *</span>
            <select name="angler_booked_seats" aria-label="已有人數">
              ${seatOptionsHtml(prefillAnglerTotal, 1, 1)}
            </select>
          </label>
          <div class="cp-field">
            <span class="cp-label">仲差</span>
            <div class="cp-readonly-val" aria-live="polite"><strong id="cp-angler-need">${prefillAnglerTotal - 1}</strong> 位</div>
          </div>
        </div>

        <!-- 釣友夾船自動計費結果卡（低飽和高級配色即時試算） -->
        <div class="cp-calc-box" id="cp-auto-calc"${initIsSplit ? '' : ' hidden'} aria-live="polite">
          <div class="cp-calc-row">
            <div class="cp-calc-item">
              <span class="cp-calc-lbl">全船總費用</span>
              <strong class="cp-num-total" id="cp-calc-total">$0</strong>
            </div>
            <span class="cp-calc-op" aria-hidden="true">÷</span>
            <div class="cp-calc-item">
              <span class="cp-calc-lbl">全船人數</span>
              <strong class="cp-num-seats" id="cp-calc-seats">${prefillAnglerTotal} 位</strong>
            </div>
            <span class="cp-calc-op" aria-hidden="true">＝</span>
            <div class="cp-calc-item is-result">
              <span class="cp-calc-lbl">預計每位</span>
              <strong class="cp-num-per" id="cp-calc-per">—</strong>
            </div>
          </div>
        </div>

        <label class="cp-field">
          <span class="cp-label">聯絡 WhatsApp *（確認後先顯示俾對方）</span>
          <input type="tel" name="whatsapp" required maxlength="20" inputmode="tel" value="${esc(savedWa())}" placeholder="例：91234567">
        </label>

        <label class="cp-field">
          <span class="cp-label">補充備註（選填，限 120 字）</span>
          <textarea name="notes" rows="2" maxlength="120" placeholder="例：新手歡迎、自備暈浪丸及防曬">${esc(prefillNotes)}</textarea>
        </label>

        <label class="cp-check">
          <input type="checkbox" name="agree" required>
          <span>我確認資料屬實，並明白釣港僅提供拼船資訊配對，不參與任何收費、船隻營運或海事安排；出海安全、合規及一切費用均由發起人與參與者自行負責。</span>
        </label>
        <p class="com-error" role="alert"></p>
      </div>
      <div class="com-dialog-actions">
        <button type="button" class="btn btn-outline" data-close>取消</button>
        <button type="submit" class="btn btn-primary">發佈拼船團</button>
      </div>
    </form>`;

    const form = dlg.querySelector('form');
    wireDatePicker(form);
    const errEl = form.querySelector('.com-error');
    const pierLabel = form.querySelector('#cp-pier-label');
    const priceLabel = form.querySelector('#cp-price-label');
    const regionCustomBlock = form.querySelector('[data-cp-block="region-custom"]');
    const regionCustomInput = form.elements.region_custom;
    const calcBox = form.querySelector('#cp-auto-calc');
    const calcTotalEl = form.querySelector('#cp-calc-total');
    const calcSeatsEl = form.querySelector('#cp-calc-seats');
    const calcPerEl = form.querySelector('#cp-calc-per');
    const boatNeedEl = form.querySelector('#cp-boat-need');
    const anglerNeedEl = form.querySelector('#cp-angler-need');
    form.querySelector('[data-close]').onclick = () => dlg.close();

    function syncRegionCustomUi() {
      const isOther = form.elements.region?.value === REGION_OTHER;
      if (regionCustomBlock) regionCustomBlock.hidden = !isOther;
      if (regionCustomInput) regionCustomInput.required = isOther;
    }

    function syncSeatSelect(selectEl, totalSeats, minVal) {
      if (!selectEl) return minVal;
      const cur = parseInt(selectEl.value, 10);
      const maxVal = Math.max(minVal, totalSeats - 1);
      const next = Number.isFinite(cur) ? Math.max(minVal, Math.min(maxVal, cur)) : minVal;
      selectEl.innerHTML = seatOptionsHtml(totalSeats, minVal, next);
      selectEl.value = String(next);
      return next;
    }

    function syncBoatSeatsSelect(rebuildSelect = true) {
      const total = Math.max(2, Math.min(30, parseInt(form.elements.total_seats?.value, 10) || 6));
      const booked = rebuildSelect
        ? syncSeatSelect(form.elements.external_booked_seats, total, 0)
        : Math.max(0, Math.min(total - 1, parseInt(form.elements.external_booked_seats?.value, 10) || 0));
      if (boatNeedEl) boatNeedEl.textContent = String(Math.max(1, total - booked));
    }

    function updateAutoCalc(rebuildSelect = false) {
      const isBoat = form.elements.kind.value === 'boat_direct';
      const isSplit = !isBoat;
      const totalSeats = Math.max(2, Math.min(20, parseInt(form.elements.angler_total_seats?.value, 10) || 4));
      const bookedSeats = rebuildSelect
        ? syncSeatSelect(form.elements.angler_booked_seats, totalSeats, 1)
        : Math.max(1, Math.min(totalSeats - 1, parseInt(form.elements.angler_booked_seats?.value, 10) || 1));
      const remain = Math.max(1, totalSeats - bookedSeats);
      if (anglerNeedEl) anglerNeedEl.textContent = String(remain);
      if (calcBox) calcBox.hidden = !isSplit;
      if (!isSplit) return;
      const totalFee = Math.max(0, parseInt(form.elements.price_per_person?.value, 10) || 0);
      if (calcTotalEl) calcTotalEl.textContent = totalFee > 0 ? `$${HK_NUM.format(totalFee)}` : '$0';
      if (calcSeatsEl) calcSeatsEl.textContent = `${totalSeats} 位`;
      if (calcPerEl) {
        calcPerEl.textContent = totalFee > 0 ? `約 $${HK_NUM.format(Math.round(totalFee / totalSeats))}/位` : '—';
      }
    }

    function syncPriceUi() {
      const isBoat = form.elements.kind.value === 'boat_direct';
      const isSplit = !isBoat;
      if (priceLabel) priceLabel.textContent = isSplit ? '全船總費用（HKD）*' : '人均預計費用（HKD）*';
      form.elements.price_per_person.placeholder = isSplit ? '例：1200' : '例：450';
      if (isSplit) {
        if (!form.elements.price_note.value.trim()) form.elements.price_note.value = '除人數';
      } else if (form.elements.price_note.value.trim() === '除人數') {
        form.elements.price_note.value = '';
      }
      updateAutoCalc(false);
    }

    if (form.elements.region) {
      form.elements.region.addEventListener('change', syncRegionCustomUi);
    }

    form.querySelectorAll('[data-share-opt]').forEach(btn => {
      btn.onclick = () => {
        const v = btn.dataset.shareOpt;
        form.elements.share_type.value = v;
        form.querySelectorAll('[data-share-opt]').forEach(b => b.classList.toggle('active', b === btn));
        form.elements.pier.placeholder = v === 'charter_split' ? '例：流浮山租細艇' : '例：西貢公眾碼頭';
        if (v === 'charter_split' && !form.elements.pier.value && form.elements.region.value === '西貢') {
          form.elements.region.value = '流浮山';
          syncRegionCustomUi();
        }
        syncPriceUi();
      };
    });

    form.querySelectorAll('[data-booked-opt]').forEach(btn => {
      btn.onclick = () => {
        form.elements.boat_booked_status.value = btn.dataset.bookedOpt;
        form.querySelectorAll('[data-booked-opt]').forEach(b => b.classList.toggle('active', b === btn));
      };
    });

    if (form.elements.angler_total_seats) {
      const onAnglerTotalChange = () => updateAutoCalc(true);
      form.elements.angler_total_seats.addEventListener('input', onAnglerTotalChange);
      form.elements.angler_total_seats.addEventListener('change', onAnglerTotalChange);
    }
    if (form.elements.total_seats) {
      form.elements.total_seats.addEventListener('input', () => syncBoatSeatsSelect(true));
      form.elements.total_seats.addEventListener('change', () => syncBoatSeatsSelect(true));
    }
    if (form.elements.external_booked_seats) {
      form.elements.external_booked_seats.addEventListener('change', () => syncBoatSeatsSelect(false));
    }
    ['price_per_person', 'angler_booked_seats'].forEach(name => {
      const inp = form.elements[name];
      if (inp) {
        inp.addEventListener('input', () => updateAutoCalc(false));
        inp.addEventListener('change', () => updateAutoCalc(false));
      }
    });

    const boatBlock = form.querySelector('[data-cp-block="boat"]');
    const anglerBlock = form.querySelector('[data-cp-block="angler"]');
    const boatSeatsBlock = form.querySelector('[data-cp-block="boat-seats"]');
    const anglerSeatsBlock = form.querySelector('[data-cp-block="angler-seats"]');
    const merchantSel = form.querySelector('select[name="merchant_id"]');

    function applyBoatFields(boat) {
      if (!boat) return;
      const br = String(boat.region || '').trim();
      if (br) {
        if (getRegions().includes(br)) {
          form.elements.region.value = br;
          if (regionCustomInput) regionCustomInput.value = '';
        } else {
          form.elements.region.value = REGION_OTHER;
          if (regionCustomInput) regionCustomInput.value = br;
        }
        syncRegionCustomUi();
      }
      const pier = boat.pier || boat.departure_pier || boat.departure || '';
      if (pier) form.elements.pier.value = pier;
      if (boat.price_from != null) form.elements.price_per_person.value = String(boat.price_from);
      if (boat.capacity != null) {
        form.elements.total_seats.value = String(Math.min(30, Math.max(2, Number(boat.capacity))));
        syncBoatSeatsSelect();
      }
      if (boat.whatsapp && !form.elements.whatsapp.value) form.elements.whatsapp.value = boat.whatsapp;
    }

    function syncKindUi(k) {
      const isBoat = k === 'boat_direct';
      form.elements.kind.value = k;
      form.querySelectorAll('[data-kind-opt]').forEach(b => b.classList.toggle('active', b.dataset.kindOpt === k));
      if (boatBlock) boatBlock.hidden = !isBoat;
      if (anglerBlock) anglerBlock.hidden = isBoat;
      if (boatSeatsBlock) boatSeatsBlock.hidden = !isBoat;
      if (anglerSeatsBlock) anglerSeatsBlock.hidden = isBoat;
      if (pierLabel) pierLabel.textContent = isBoat ? '上船地點（碼頭）*' : '上船地點／碼頭 *';
      form.elements.pier.placeholder = isBoat ? '例：西貢公眾碼頭'
        : (form.elements.share_type?.value === 'charter_split' ? '例：流浮山租細艇' : '例：西貢公眾碼頭');
      if (isBoat) {
        if (singleLockedBoat) applyBoatFields(singleLockedBoat);
        else if (merchantSel?.value) applyBoatFields(myBoats.find(x => x.id === merchantSel.value));
      }
      syncPriceUi();
    }

    if (canBoatDirect) {
      form.querySelectorAll('[data-kind-opt]').forEach(btn => {
        btn.onclick = () => syncKindUi(btn.dataset.kindOpt);
      });
      if (merchantSel) {
        merchantSel.onchange = () => applyBoatFields(myBoats.find(x => x.id === merchantSel.value));
      }
      if (defaultKind === 'boat_direct') syncKindUi('boat_direct');
    }
    syncRegionCustomUi();
    syncBoatSeatsSelect();
    syncPriceUi();

    form.onsubmit = async e => {
      e.preventDefault();
      errEl.textContent = '';
      const kind = form.elements.kind.value;
      const isBoat = kind === 'boat_direct';
      const isSplit = !isBoat;
      const price = parseInt(form.elements.price_per_person.value, 10);
      let total, booked;
      if (isBoat) {
        total = parseInt(form.elements.total_seats.value, 10);
        booked = parseInt(form.elements.external_booked_seats.value, 10);
        if (!Number.isFinite(total) || !Number.isFinite(booked) || booked >= total || booked < 0) {
          errEl.textContent = '熟客／已佔位數必須細過全船總人數（至少留 1 個空位）。';
          return;
        }
      } else {
        total = parseInt(form.elements.angler_total_seats.value, 10);
        booked = parseInt(form.elements.angler_booked_seats.value, 10);
        if (!Number.isFinite(total) || total < 2 || total > 20 || !Number.isFinite(booked) || booked < 1 || booked >= total) {
          errEl.textContent = '我方已有人數必須細過全船總人數（至少留 1 個空位搵釣友）。';
          return;
        }
      }

      const rawRegion = form.elements.region.value;
      const region = rawRegion === REGION_OTHER ? String(form.elements.region_custom?.value || '').trim() : rawRegion;
      if (!region) {
        errEl.textContent = '請輸入自訂地區名（例如：香港仔、屯門）。';
        return;
      }

      const tripDate = form.elements.trip_date.value;
      if (tripDate > todayHkIso(14)) {
        errEl.textContent = ERRORS.CARPOOL_BAD_DATE;
        return;
      }

      const timeRange = `${form.elements.start_time.value}–${form.elements.end_time.value}`;
      const submitBtn = form.querySelector('[type="submit"]');
      submitBtn.disabled = true;
      try {
        const wa = form.elements.whatsapp.value.trim();
        const merchantId = isBoat
          ? (form.elements.merchant_id?.value || null)
          : (prefillBoat?.id || null);
        const bookingMode = (isBoat && form.elements.booking_mode) ? form.elements.booking_mode.value : 'in_app';
        const shareType = isBoat ? 'boat_join' : (form.elements.share_type?.value || 'boat_join');
        const bookedStatus = isBoat ? 'booked' : (form.elements.boat_booked_status?.value || 'pending_confirm');
        const pier = form.elements.pier.value.trim();
        let priceNote = form.elements.price_note.value.trim();
        if (isSplit && !isSplitPriceNote(priceNote)) {
          priceNote = priceNote ? `除人數・${priceNote}` : '除人數';
        }
        const notes = form.elements.notes.value.trim();

        const newId = await callRpc('carpool_create', {
          p_kind: kind,
          p_trip_date: tripDate,
          p_time_range: timeRange,
          p_region: region,
          p_pier: pier,
          p_method: '',
          p_price_per_person: Number.isFinite(price) ? price : 0,
          p_price_note: priceNote,
          p_total_seats: total,
          p_external_booked_seats: booked,
          p_whatsapp: wa,
          p_notes: notes,
          p_merchant_id: merchantId || null,
          p_booking_mode: bookingMode,
          p_share_type: shareType,
          p_boat_booked_status: bookedStatus
        });
        rememberWa(wa);
        dlg.close();
        toast(!isBoat && merchantId ? '已發佈拼船團，並已通知船家確認檔期！' : '已發佈拼船團！');
        if (screen) {
          if (screen.filter === 'captains') {
            screen.filter = 'all';
            screen.merchantFilterId = null;
            screen.merchantFilterName = '';
            syncFilterButtons(screen);
          }
          screen.highlightId = newId;
          await Promise.all([loadActiveView(screen), loadQuickRepost(screen)]);
        }
        const boatObj = myBoats.find(b => b.id === merchantId);
        openPromoModal({
          id: newId,
          kind,
          share_type: shareType,
          merchant_name: boatObj?.name || prefillBoat?.name || '',
          trip_date: tripDate,
          time_range: timeRange,
          region,
          pier,
          price_per_person: Number.isFinite(price) ? price : 0,
          price_note: priceNote,
          total_seats: total,
          booked_seats: booked,
          remaining_seats: total - booked,
          notes
        }, true);
      } catch (err) {
        const msg = errorMessage(err, '未能發佈拼船團，請再試。');
        if (isQuotaError(err)) {
          errEl.textContent = '';
          showLimitPopup(dlg, msg);
        } else {
          errEl.textContent = msg;
          errEl.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
        }
        submitBtn.disabled = false;
      }
    };

    showDialog(dlg);
  }

  function openApplyModal(screen, item) {
    if (!requireLogin('申請加入拼船')) return;
    const maxSeats = Math.min(2, Math.max(1, Number(item.remaining_seats) || 1));
    const dlg = getDialog();
    dlg.innerHTML = `<form class="cp-form cp-apply-form">
      <h2>申請加入拼船</h2>
      <div class="com-dialog-body cp-dialog-body">
        <div class="cp-summary-box cp-apply-summary">
          <div class="cp-apply-sum-row">上船地點：<strong>${esc(formatLocation(item.pier, item.region))}</strong></div>
          <div class="cp-apply-sum-row">出發日期：${formatTripDateHtml(item.trip_date, item.time_range)}</div>
          <div class="cp-apply-sum-row cp-apply-sum-remain">仲差 <strong class="cp-rem-num">${item.remaining_seats}</strong> 位</div>
        </div>

        <div class="cp-field">
          <span class="cp-label">申請人數</span>
          <div class="cp-seg-mini" role="group" aria-label="申請人數">
            <button type="button" class="filter-chip active" data-seat-opt="1">1 位</button>
            ${maxSeats >= 2 ? '<button type="button" class="filter-chip" data-seat-opt="2">2 位</button>' : ''}
          </div>
          <input type="hidden" name="seats" value="1">
        </div>

        <label class="cp-field">
          <span class="cp-label">你嘅 WhatsApp *</span>
          <input type="tel" name="whatsapp" required maxlength="20" inputmode="tel" value="${esc(savedWa())}" placeholder="例：91234567">
          <small class="cp-hint">電話唔會公開，只喺團長確認你嘅申請後先會互相睇到。</small>
        </label>

        <label class="cp-field">
          <span class="cp-label">備註（限 40 字）</span>
          <input type="text" name="note" maxlength="40" placeholder="例：新手想借竿">
        </label>

        <p class="cp-anti-scam">免責與防騙提醒：釣港僅提供資訊配對，不參與收費、船隻營運或海事安排；團長確認後請於 24 小時內 WhatsApp 核實安全及訂金安排，切勿向未核實身份嘅陌生人預付大額訂金。</p>
        <p class="com-error" role="alert"></p>
      </div>
      <div class="com-dialog-actions">
        <button type="button" class="btn btn-outline" data-close>取消</button>
        <button type="submit" class="btn btn-primary">送出申請</button>
      </div>
    </form>`;

    const form = dlg.querySelector('form');
    const errEl = form.querySelector('.com-error');
    form.querySelector('[data-close]').onclick = () => dlg.close();
    form.querySelectorAll('[data-seat-opt]').forEach(btn => {
      btn.onclick = () => {
        form.elements.seats.value = btn.dataset.seatOpt;
        form.querySelectorAll('[data-seat-opt]').forEach(b => b.classList.toggle('active', b === btn));
      };
    });

    form.onsubmit = async e => {
      e.preventDefault();
      errEl.textContent = '';
      const submitBtn = form.querySelector('[type="submit"]');
      submitBtn.disabled = true;
      try {
        const wa = form.elements.whatsapp.value.trim();
        await callRpc('carpool_apply', {
          p_carpool_id: item.id,
          p_seats: parseInt(form.elements.seats.value, 10) || 1,
          p_whatsapp: wa,
          p_note: form.elements.note.value.trim()
        });
        rememberWa(wa);
        dlg.close();
        toast('已送出申請！團長確認後你會喺鈴鐺收到通知。');
        await loadList(screen);
        window.pushLib?.promptIfEligible?.('carpool_apply');
      } catch (err) {
        errEl.textContent = errorMessage(err, '未能送出申請，請再試。');
        submitBtn.disabled = false;
      }
    };

    showDialog(dlg);
  }

  function openTemplateModal(detail, onDone) {
    const tpl = effectiveTemplate(detail);
    const dlg = getDialog();
    dlg.classList.add('is-template');
    dlg.innerHTML = `<form class="cp-form">
      <h2>設定收訂／集合預設模板</h2>
      <div class="com-dialog-body cp-dialog-body">
        <label class="cp-field">
          <span class="cp-label">收訂資料</span>
          <textarea name="payment" rows="3" maxlength="140" placeholder="例：訂金 $200/位，請轉數至 91234567（陳生），過數後麻煩截圖">${esc(tpl.payment)}</textarea>
        </label>
        <label class="cp-field">
          <span class="cp-label">上船地點提示</span>
          <textarea name="meeting" rows="3" maxlength="140" placeholder="例：西貢新公眾碼頭 3 號梯上船，請提早 15 分鐘集合">${esc(tpl.meeting)}</textarea>
        </label>
        <button type="button" class="btn btn-outline cp-tpl-copy-btn" data-cp-copy-tpl>複製內容</button>
        <p class="com-error" role="alert"></p>
      </div>
      <div class="com-dialog-actions">
        <button type="button" class="btn btn-outline" data-close>取消</button>
        <button type="submit" class="btn btn-primary">儲存模板</button>
      </div>
    </form>`;

    const form = dlg.querySelector('form');
    const errEl = form.querySelector('.com-error');
    form.querySelector('[data-close]').onclick = () => onDone();
    form.querySelector('[data-cp-copy-tpl]').onclick = async () => {
      const parts = [];
      const pay = form.elements.payment.value.trim();
      const meet = form.elements.meeting.value.trim();
      if (pay) parts.push(`收訂資料：${pay}`);
      if (meet) parts.push(`上船地點提示：${meet}`);
      if (!parts.length) {
        toast('請先填寫收訂資料或上船地點提示');
        return;
      }
      const ok = await copyText(parts.join('\n\n'));
      toast(ok ? '已複製內容！可直接貼去 WhatsApp 發俾釣友' : '複製失敗，請長按文字複製');
    };
    form.onsubmit = async e => {
      e.preventDefault();
      errEl.textContent = '';
      const pay = form.elements.payment.value.trim();
      const meet = form.elements.meeting.value.trim();
      saveLocalTemplate(pay, meet);
      if (detail.merchant_id) {
        try {
          await callRpc('carpool_save_captain_template', {
            p_merchant_id: detail.merchant_id,
            p_payment_template: pay,
            p_meeting_note: meet
          });
        } catch (_) {
          // Local storage fallback already saved for preview
        }
      }
      toast('已儲存！確認團員後撳「WhatsApp 收訂」就會自動帶入');
      onDone();
    };
    showDialog(dlg);
  }

  function openBulkNotifyModal(detail, confirmed, onDone) {
    const dlg = getDialog();
    const hostRole = detail.kind === 'boat_direct' ? '船家' : '團長';
    const defaultReminder = effectiveTemplate(detail).meeting || '請提早 15 分鐘到碼頭集合，帶齊防曬、暈浪丸同足夠飲用水。';
    const defaultReschedule = `因天氣風浪大需要改期，請聯絡${hostRole}安排改期或退訂。`;

    dlg.innerHTML = `<form class="cp-form">
      <h2>通知全部已確認團員（${confirmed.length} 人）</h2>
      <div class="com-dialog-body cp-dialog-body">
        <div class="cp-seg-mini" role="group" aria-label="通知類型">
          <button type="button" class="filter-chip active" data-nt-kind="carpool_reminder">出發集合提醒</button>
          <button type="button" class="filter-chip" data-nt-kind="carpool_reschedule">風浪改期通知</button>
        </div>
        <input type="hidden" name="kind" value="carpool_reminder">
        <label class="cp-field">
          <span class="cp-label">通知內容（限 80 字）</span>
          <textarea name="msg" rows="3" maxlength="80">${esc(defaultReminder)}</textarea>
        </label>
        ${confirmed.length ? `<section class="cp-m-sec">
          <h3>或逐個一鍵發 WhatsApp（已自動帶入上面文案）</h3>
          <div class="cp-quick-row" id="cp-wa-batch-links"></div>
        </section>` : '<p class="cp-muted-note">未有已確認嘅 App 團員</p>'}
        <p class="com-error" role="alert"></p>
      </div>
      <div class="com-dialog-actions">
        <button type="button" class="btn btn-outline" data-close>返回名單</button>
        <button type="submit" class="btn btn-primary"${confirmed.length ? '' : ' disabled'}>發送 App 通知</button>
      </div>
    </form>`;

    const form = dlg.querySelector('form');
    const errEl = form.querySelector('.com-error');
    const waLinksBox = form.querySelector('#cp-wa-batch-links');
    form.querySelector('[data-close]').onclick = () => onDone();

    function paintWaBatch() {
      if (!waLinksBox) return;
      const mode = form.elements.kind.value;
      const text = buildReminderWaMessage(detail, mode, form.elements.msg.value.trim());
      waLinksBox.innerHTML = confirmed.filter(b => b.whatsapp).map(b =>
        `<a class="btn btn-primary cp-btn-sm cp-wa-btn" href="${esc(waHref(b.whatsapp, text))}" target="_blank" rel="noopener">WhatsApp ${esc(b.applicant_name)}</a>`
      ).join('') || '<p class="cp-muted-note">未有可發送嘅 WhatsApp 號碼</p>';
    }

    form.querySelectorAll('[data-nt-kind]').forEach(btn => {
      btn.onclick = () => {
        const k = btn.dataset.ntKind;
        form.elements.kind.value = k;
        form.querySelectorAll('[data-nt-kind]').forEach(b => b.classList.toggle('active', b === btn));
        form.elements.msg.value = k === 'carpool_reschedule' ? defaultReschedule : defaultReminder;
        paintWaBatch();
      };
    });
    form.elements.msg.oninput = paintWaBatch;
    paintWaBatch();

    form.onsubmit = async e => {
      e.preventDefault();
      errEl.textContent = '';
      const submitBtn = form.querySelector('[type="submit"]');
      submitBtn.disabled = true;
      try {
        const count = await callRpc('carpool_notify_confirmed', {
          p_carpool_id: detail.id,
          p_kind: form.elements.kind.value,
          p_message: form.elements.msg.value.trim()
        });
        toast(`已發送通知俾 ${count || confirmed.length} 位團員！`);
        onDone();
      } catch (err) {
        errEl.textContent = errorMessage(err, '未能發送通知，請稍後再試。');
        submitBtn.disabled = false;
      }
    };

    showDialog(dlg);
  }

  async function openManageModal(screen, carpoolId) {
    const dlg = getDialog();
    dlg.innerHTML = `<div class="cp-form">
      <h2>管理報名名單</h2>
      <div class="com-dialog-body cp-dialog-body"><p class="com-status" role="status">載入名單中…</p></div>
      <div class="com-dialog-actions"><button type="button" class="btn btn-outline" data-close>關閉</button></div>
    </div>`;
    dlg.querySelector('[data-close]').onclick = () => dlg.close();
    showDialog(dlg);

    async function paint() {
      const body = dlg.querySelector('.cp-dialog-body');
      try {
        const detail = await callRpc('carpool_detail', { p_id: carpoolId });
        if (!detail) {
          body.innerHTML = '<p class="com-status">搵唔到呢個拼船團。</p>';
          return;
        }
        const bookings = Array.isArray(detail.bookings) ? detail.bookings : [];
        const pending = bookings.filter(b => b.status === 'pending');
        const confirmed = bookings.filter(b => b.status === 'confirmed');
        const paidSeats = confirmed.filter(b => b.deposit_paid).reduce((s, b) => s + Number(b.seats || 0), 0);
        const unpaidSeats = Math.max(0, (Number(detail.confirmed_seats) || 0) - paidSeats);
        const maxExt = Math.max(0, detail.total_seats - (Number(detail.confirmed_seats) || 0));
        const isCancelled = detail.status === 'cancelled';
        const isFull = detail.status === 'full' || detail.remaining_seats <= 0;
        const isBoatDirect = detail.kind === 'boat_direct';

        const extLabel = isBoatDirect ? '線下／外來人數' : '我方人數（含自己）';
        const extSub = isBoatDirect ? 'WhatsApp／熟客，不含釣港團員' : '不含下方釣港團員';
        const extShort = isBoatDirect ? '線下外來' : '我方';
        const confirmedSeats = Number(detail.confirmed_seats) || 0;
        const extSeats = Number(detail.external_booked_seats) || 0;

        body.innerHTML = `
          <div class="cp-summary-box">
            <strong>${esc(formatTripDate(detail.trip_date, detail.time_range))} · ${esc(detail.pier)}</strong>
            <div class="cp-summary-breakdown">
              <span>全船 <strong>${detail.total_seats} 位</strong>：${extShort} <strong>${extSeats}</strong> ＋ 釣港團員 <strong>${confirmedSeats}</strong> ＝ 已報 <strong>${detail.booked_seats} 位</strong></span>
              <span class="cp-rem-highlight">（${detail.remaining_seats > 0 ? `仲差 ${detail.remaining_seats} 位` : '已滿員'}）</span>
            </div>
            ${confirmed.length && isBoatDirect ? `<span>App 團員：已收訂 ${paidSeats} 位 · 未收訂 ${unpaidSeats} 位</span>` : ''}
          </div>

          ${!isCancelled ? `
          <div class="cp-stepper-card">
            <div class="cp-stepper-label">
              <strong>${extLabel}</strong>
              <small>${extSub}</small>
            </div>
            <div class="cp-stepper">
              <button type="button" class="cp-step-btn" data-ext-delta="-1"${extSeats <= 0 ? ' disabled' : ''} aria-label="減少${extLabel}">−</button>
              <span class="cp-step-val">${extSeats}</span>
              <button type="button" class="cp-step-btn" data-ext-delta="1"${extSeats >= maxExt ? ' disabled' : ''} aria-label="增加${extLabel}">＋</button>
            </div>
          </div>

          <div class="cp-util-bar${isBoatDirect ? '' : ' is-3'}">
            ${isBoatDirect ? '<button type="button" class="btn btn-outline" data-m-util="template">收訂模板</button>' : ''}
            <button type="button" class="btn btn-outline" data-m-util="notify">通知全團</button>
            <button type="button" class="btn btn-outline" data-m-util="roster">複製名單</button>
            <button type="button" class="btn btn-outline" data-m-util="toggle-full">${isFull ? '重開 1 位' : '一鍵截團'}</button>
          </div>
          ` : ''}

          <section class="cp-m-sec">
            <h3>待確認申請（${pending.length}）</h3>
            ${pending.map(b => `<div class="cp-bk-row">
              <div class="cp-bk-top">
                <div class="cp-bk-info">
                  <strong>${esc(b.applicant_name)} · ${b.seats} 位</strong>
                  <small>${relativeTime(b.created_at)}${b.note ? ' · ' + esc(b.note) : ''}</small>
                </div>
              </div>
              <div class="cp-bk-btns">
                <button type="button" class="btn btn-primary cp-btn-sm cp-wa-btn" data-bk-act="confirm" data-bk-id="${esc(b.id)}">✓ 接受留位</button>
                <button type="button" class="btn btn-outline cp-btn-sm" data-bk-act="decline" data-bk-id="${esc(b.id)}">婉拒</button>
              </div>
            </div>`).join('')}
          </section>

          <section class="cp-m-sec">
            <h3>已確認團員（${confirmed.length}）</h3>
            ${confirmed.map(b => {
              const href = waHref(b.whatsapp, buildConfirmWaMessage(detail, b));
              return `<div class="cp-bk-row">
                <div class="cp-bk-top">
                  <div class="cp-bk-info">
                    <strong>${esc(b.applicant_name)} · ${b.seats} 位</strong>
                    <small>${b.note ? esc(b.note) : (isBoatDirect ? '已確認留位（24 小時內聯絡落訂）' : '已確認留位（24 小時內聯絡確認上船細節）')}</small>
                  </div>
                  <button type="button" class="cp-deposit-btn${b.deposit_paid ? ' is-paid' : ''}" data-bk-deposit="${esc(b.id)}" data-paid="${b.deposit_paid ? '1' : '0'}">${b.deposit_paid ? '✓ 已收訂' : '未收訂'}</button>
                </div>
                <div class="cp-bk-btns">
                  ${href ? `<a class="btn btn-primary cp-btn-sm cp-wa-btn" href="${esc(href)}" target="_blank" rel="noopener">${isBoatDirect ? 'WhatsApp 收訂' : 'WhatsApp 聯絡'}</a>` : ''}
                  <button type="button" class="btn btn-outline cp-btn-sm" data-bk-act="remove" data-bk-id="${esc(b.id)}">釋放位數</button>
                </div>
              </div>`;
            }).join('')}
          </section>

          ${!isCancelled ? `<section class="cp-m-sec cp-danger-zone">
            <button type="button" class="btn btn-outline cp-btn-danger" data-cp-cancel-trip>取消整個拼船團</button>
          </section>` : '<p class="cp-cancel-note">此團已取消</p>'}
          <p class="com-error" role="alert"></p>
        `;

        const errEl = body.querySelector('.com-error');

        body.querySelectorAll('[data-ext-delta]').forEach(btn => {
          btn.onclick = async () => {
            const nextExt = Math.min(maxExt, Math.max(0, detail.external_booked_seats + parseInt(btn.dataset.extDelta, 10)));
            btn.disabled = true;
            errEl.textContent = '';
            try {
              await callRpc('carpool_update_seats', {
                p_carpool_id: carpoolId,
                p_external_booked: nextExt,
                p_manual_full: null
              });
              await paint();
              await loadList(screen);
            } catch (err) {
              errEl.textContent = errorMessage(err);
              btn.disabled = false;
            }
          };
        });

        body.querySelectorAll('[data-m-util]').forEach(btn => {
          btn.onclick = async () => {
            const act = btn.dataset.mUtil;
            if (act === 'template') {
              openTemplateModal(detail, () => openManageModal(screen, carpoolId));
            } else if (act === 'notify') {
              openBulkNotifyModal(detail, confirmed, () => openManageModal(screen, carpoolId));
            } else if (act === 'roster') {
              const ok = await copyText(buildRosterText(detail, confirmed));
              toast(ok ? '已複製全團名單！可直接貼去 WhatsApp 備份' : '複製失敗，請再試');
            } else if (act === 'toggle-full') {
              btn.disabled = true;
              try {
                await callRpc('carpool_update_seats', {
                  p_carpool_id: carpoolId,
                  p_external_booked: null,
                  p_manual_full: !isFull
                });
                toast(!isFull ? '已一鍵截團（標記滿員）' : '已釋放 1 個空位重新開放');
                await paint();
                await loadList(screen);
              } catch (err) {
                errEl.textContent = errorMessage(err);
                btn.disabled = false;
              }
            }
          };
        });

        body.querySelectorAll('[data-bk-deposit]').forEach(btn => {
          btn.onclick = async () => {
            const nextPaid = btn.dataset.paid !== '1';
            btn.disabled = true;
            errEl.textContent = '';
            try {
              await callRpc('carpool_toggle_deposit', { p_booking_id: btn.dataset.bkDeposit, p_paid: nextPaid });
              toast(nextPaid ? '已標記為「✓ 已收訂」' : '已改回「未收訂」');
              await paint();
              await loadList(screen);
            } catch (err) {
              errEl.textContent = errorMessage(err);
              btn.disabled = false;
            }
          };
        });

        body.querySelectorAll('[data-bk-act]').forEach(btn => {
          btn.onclick = async () => {
            const act = btn.dataset.bkAct;
            if (act === 'remove' && !confirm('確定釋放呢位團員嘅位置？對方會收到通知。')) return;
            btn.disabled = true;
            errEl.textContent = '';
            try {
              await callRpc('carpool_respond', { p_booking_id: btn.dataset.bkId, p_action: act });
              toast(act === 'confirm' ? '已接受！現可撳「WhatsApp 收訂」零打字發訂金訊息' : act === 'decline' ? '已婉拒該申請' : '已釋放該位置');
              await paint();
              await loadList(screen);
            } catch (err) {
              errEl.textContent = errorMessage(err);
              btn.disabled = false;
            }
          };
        });

        const cancelBtn = body.querySelector('[data-cp-cancel-trip]');
        if (cancelBtn) {
          cancelBtn.onclick = async () => {
            const reason = prompt('請輸入取消原因（例：天氣風浪大取消），所有報名釣友會收到通知：', '天氣風浪大，改期再約');
            if (reason === null) return;
            cancelBtn.disabled = true;
            try {
              await callRpc('carpool_cancel', { p_carpool_id: carpoolId, p_reason: reason.trim() });
              toast('已取消此拼船團並通知團員');
              dlg.close();
              await loadList(screen);
            } catch (err) {
              errEl.textContent = errorMessage(err);
              cancelBtn.disabled = false;
            }
          };
        }
      } catch (err) {
        body.innerHTML = `<p class="com-error">${esc(errorMessage(err, '載入失敗'))}</p>`;
      }
    }

    await paint();
  }

  async function handleWithdraw(screen, bookingId, isConfirmed, btn) {
    const msg = isConfirmed
      ? '你已經獲確認留位，確定退出此團並釋放位數？團長會收到通知。'
      : '確定撤回呢個拼船申請？';
    if (!confirm(msg)) return;
    btn.disabled = true;
    try {
      await callRpc('carpool_withdraw', { p_booking_id: bookingId });
      toast(isConfirmed ? '已退出並釋放位數' : '已撤回申請');
      await loadList(screen);
    } catch (err) {
      toast(errorMessage(err));
      btn.disabled = false;
    }
  }

  function openReportModal(item) {
    if (!requireLogin('檢舉拼船團')) return;
    const dlg = getDialog();
    dlg.innerHTML = `<form class="cp-form">
      <h2>檢舉呢個拼船團</h2>
      <div class="com-dialog-body cp-dialog-body">
        <label class="cp-field">
          <span class="cp-label">檢舉原因 *</span>
          <select name="reason" required>
            ${Object.entries(REPORT_REASONS).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('')}
          </select>
        </label>
        <label class="cp-field">
          <span class="cp-label">補充說明（選填，限 150 字）</span>
          <textarea name="detail" rows="3" maxlength="150" placeholder="簡述問題，協助管理員跟進"></textarea>
        </label>
        <p class="com-error" role="alert"></p>
      </div>
      <div class="com-dialog-actions">
        <button type="button" class="btn btn-outline" data-close>取消</button>
        <button type="submit" class="btn btn-primary">送出檢舉</button>
      </div>
    </form>`;
    const form = dlg.querySelector('form');
    const errEl = form.querySelector('.com-error');
    form.querySelector('[data-close]').onclick = () => dlg.close();
    form.onsubmit = async e => {
      e.preventDefault();
      const submitBtn = form.querySelector('[type="submit"]');
      submitBtn.disabled = true;
      try {
        await callRpc('carpool_report', {
          p_carpool_id: item.id,
          p_reason: form.elements.reason.value,
          p_detail: form.elements.detail.value.trim()
        });
        dlg.close();
        toast('已收到檢舉，多謝幫手維護釣港安全。');
      } catch (err) {
        errEl.textContent = errorMessage(err, '未能送出檢舉，請稍後再試。');
        submitBtn.disabled = false;
      }
    };
    showDialog(dlg);
  }

  function openCreateForBoat(merchantRow) {
    if (!requireLogin('發起拼船')) return;
    pendingPrefillBoat = merchantRow || null;
    if (window.community?.openCarpool) {
      window.community.openCarpool(null, merchantRow);
    } else if (typeof window.switchView === 'function') {
      window.switchView('community');
    }
  }

  async function renderMerchantSection(container, merchantRow) {
    if (!container || !merchantRow || merchantRow.type !== 'boat') return;
    container.hidden = true;
    container.innerHTML = '';

    try {
      const [overview] = await Promise.all([
        callRpc('carpool_merchant_overview', { p_merchant_id: merchantRow.id }),
        ensureTopCaptainLoaded(true)
      ]);
      if (!container.isConnected) return;
      if (!overview || !overview.is_verified) {
        container.hidden = true;
        container.innerHTML = '';
        return;
      }

      const allRows = Array.isArray(overview.trips) ? overview.trips : [];
      const rows = allRows.filter(it => it.status === 'open' && Number(it.remaining_seats ?? 1) > 0);
      const boatStats = verifiedBoatMap.get(merchantRow.id) || null;
      container.hidden = false;
      container.innerHTML = `
        <div class="cp-mer-head">
          <div class="cp-mer-title">
            ${verifiedBadgeHtml(merchantRow.id)}
            <h2>近期拼船團</h2>
          </div>
          <button type="button" class="btn btn-outline cp-mer-create" data-cp-mer-create>搵人夾呢位船家嘅船</button>
        </div>
        <div class="cp-stats-row cp-mer-stats">${captainStatsHtml(boatStats)}</div>
        <div class="cp-mer-list"></div>
      `;
      container.querySelector('[data-cp-mer-create]').onclick = () => openCreateForBoat(merchantRow);

      const listEl = container.querySelector('.cp-mer-list');
      if (!rows.length) {
        listEl.innerHTML = '<p class="cp-muted-note">呢位認證船家暫時未有招募中嘅拼船團，一撳上面掣搵釣友一齊夾，系統會即時通知船家確認檔期！</p>';
        return;
      }
      listEl.innerHTML = rows.slice(0, 5).map(item => `
        <div class="cp-mer-item">
          <div class="cp-mer-item-info">
            ${item.kind === 'boat_direct' ? verifiedBadgeHtml(merchantRow.id) : '<span class="cp-badge cp-badge-angler">釣友夾船</span>'}
            <strong>${esc(formatTripDate(item.trip_date, item.time_range))}</strong>
            <dl class="cp-facts cp-mer-facts">
              <div><dt>上船地點</dt><dd>${esc(formatLocation(item.pier, item.region))}</dd></div>
              <div><dt>價格</dt><dd>${esc(formatPrice(item.price_per_person, item.price_note, 'card'))}</dd></div>
              <div><dt>人數</dt><dd>仲差 <strong class="cp-rem-num">${item.remaining_seats}</strong> 位</dd></div>
            </dl>
          </div>
          <button type="button" class="btn btn-primary cp-btn-sm cp-mer-open-btn" data-cp-mer-open="${esc(item.id)}">查看</button>
        </div>
      `).join('');
      listEl.querySelectorAll('[data-cp-mer-open]').forEach(btn => {
        btn.onclick = () => {
          pendingHighlightId = btn.dataset.cpMerOpen;
          if (window.community?.openCarpool) window.community.openCarpool(btn.dataset.cpMerOpen, null);
        };
      });
    } catch (_) {
      if (!container.isConnected) return;
      container.hidden = true;
      container.innerHTML = '';
    }
  }

  window.carpoolLib = {
    renderTab,
    renderMerchantSection,
    openCreateForBoat,
    closeDialog,
    setHighlight: id => { pendingHighlightId = id; },
    setPendingOptions: ({ highlightId, prefillBoat, filter } = {}) => {
      if (highlightId !== undefined) pendingHighlightId = highlightId;
      if (prefillBoat !== undefined) pendingPrefillBoat = prefillBoat;
      if (filter !== undefined) pendingFilter = filter;
    }
  };
})();
