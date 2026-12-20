/* ============================================================
 * lib/carpool.js — 釣港 船家／用戶拼船（夾船）系統（MVP）
 *
 * 提供：
 *   - window.carpoolLib.renderTab(container, opts)
 *   - window.carpoolLib.renderMerchantSection(container, merchantRow)
 *   - window.carpoolLib.openCreateForBoat(merchantRow)
 *   - window.carpoolLib.consumePendingPrefill()
 *   - window.carpoolLib.closeDialog()
 * ============================================================ */
(function () {
  'use strict';

  const REGIONS = ['西貢', '屯門', '香港島', '九龍', '新界', '離島'];
  const METHODS = ['艇釣沉底', '磯釣', '夜釣墨魚', '近岸艇釣', '鐵板／假餌', '遠海／油井', '其他'];
  const TIME_PRESETS = [
    { label: '日釣 07:00–16:00', value: '07:00–16:00' },
    { label: '半日 08:00–13:00', value: '08:00–13:00' },
    { label: '夜釣 18:00–00:00', value: '18:00–00:00' }
  ];
  const REPORT_REASONS = {
    scam: '疑似詐騙／不合理訂金要求',
    unlicensed: '疑無牌艇／出海安全疑慮',
    spam: '廣告／洗版',
    offensive: '冒犯或不當內容',
    other: '其他'
  };
  const ERRORS = {
    CARPOOL_AUTH_REQUIRED: '請先登入帳戶再操作。',
    CARPOOL_BOAT_PERMISSION: '「船家直開」只限已認證船家或管理員使用。',
    CARPOOL_MERCHANT_NOT_FOUND: '搵唔到對應嘅船家資料。',
    CARPOOL_OPEN_LIMIT: '普通用戶同時最多只可發起 2 個未出發嘅「釣友夾船」團。',
    CARPOOL_BAD_INPUT: '請填齊所有必填資料。',
    CARPOOL_BAD_SEATS: '人數設定唔正確，剩餘空位必須至少有 1 位。',
    CARPOOL_BAD_DATE: '出發日期必須為今日起計 90 日內。',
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

  let pendingPrefillBoat = null;
  let pendingHighlightId = null;
  let pendingFilter = null;
  let activeScreen = null;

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
      /carpool_/i.test(msg) && /not found|does not exist|schema cache/i.test(msg);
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

  function waHref(digits, message) {
    const clean = String(digits || '').replace(/\D/g, '');
    if (!clean) return '';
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

  function todayHkIso(offsetDays = 0) {
    const now = new Date(Date.now() + offsetDays * 86400000);
    return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Hong_Kong', dateStyle: 'short' }).format(now);
  }

  function relativeTime(value) {
    const mins = Math.max(0, Math.floor((Date.now() - Date.parse(value)) / 60000));
    if (mins < 1) return '剛剛';
    if (mins < 60) return mins + ' 分鐘前';
    if (mins < 1440) return Math.floor(mins / 60) + ' 小時前';
    return Math.floor(mins / 1440) + ' 日前';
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
    return dlg;
  }

  function closeDialog() {
    const dlg = document.getElementById('cp-dialog');
    if (dlg && dlg.open) dlg.close();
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
    if (item.my_booking?.status === 'confirmed') return `<span class="cp-pill cp-pill-confirmed">✅ 已確認（${item.my_booking.seats} 位）</span>`;
    if (item.my_booking?.status === 'pending') return `<span class="cp-pill cp-pill-pending">⏳ 待確認（${item.my_booking.seats} 位）</span>`;
    if (item.status === 'full' || item.remaining_seats <= 0) return '<span class="cp-pill cp-pill-full">已滿員</span>';
    return `<span class="cp-pill cp-pill-open">仲差 ${item.remaining_seats} 位</span>`;
  }

  function cardHtml(item, highlightId) {
    const isBoat = item.kind === 'boat_direct';
    const isFull = item.status === 'full' || item.remaining_seats <= 0;
    const isCancelled = item.status === 'cancelled';
    const booked = Math.min(item.total_seats, Math.max(0, Number(item.booked_seats) || 0));
    const total = Math.max(1, Number(item.total_seats) || 1);
    const pct = Math.min(100, Math.round((booked / total) * 100));
    const dateLine = formatTripDate(item.trip_date, item.time_range);
    const priceText = item.price_per_person > 0
      ? `約 $${HK_NUM.format(item.price_per_person)}/位${item.price_note ? '・' + item.price_note : ''}`
      : (item.price_note || '收費面議');
    const waMsg = `你好！我喺「釣港 FishPort」見到 ${item.trip_date} ${item.pier} 嘅拼船團，想夾詳情。`;

    let actions = '';
    if (item.can_manage) {
      const pendingBadge = item.pending_count > 0 ? `<span class="cp-btn-badge">${item.pending_count}</span>` : '';
      actions = `
        <button type="button" class="btn btn-primary cp-btn" data-cp-action="manage" data-id="${esc(item.id)}">管理報名${pendingBadge}</button>
        ${!isCancelled ? `<button type="button" class="btn btn-outline cp-btn" data-cp-action="seats" data-id="${esc(item.id)}">調整位數</button>` : ''}
      `;
    } else if (isCancelled) {
      actions = `<span class="cp-cancel-note">${esc(item.cancel_reason || '此團已由團長取消')}</span>`;
    } else if (item.my_booking?.status === 'confirmed') {
      const href = waHref(item.host_whatsapp, waMsg);
      actions = `
        ${href ? `<a class="btn btn-primary cp-btn cp-wa-btn" href="${esc(href)}" target="_blank" rel="noopener">💬 WhatsApp 聯絡</a>` : '<span class="cp-muted-note">聯絡方式已過期隱藏</span>'}
        <button type="button" class="btn btn-outline cp-btn" data-cp-action="withdraw" data-booking-id="${esc(item.my_booking.id)}" data-confirmed="1">退出此團</button>
      `;
    } else if (item.my_booking?.status === 'pending') {
      actions = `
        <button type="button" class="btn btn-outline cp-btn" data-cp-action="withdraw" data-booking-id="${esc(item.my_booking.id)}" data-confirmed="0">撤回申請</button>
      `;
    } else if (item.booking_mode === 'whatsapp_direct') {
      const href = waHref(item.host_whatsapp, waMsg);
      actions = !isFull && href
        ? `<a class="btn btn-primary cp-btn cp-wa-btn" href="${esc(href)}" target="_blank" rel="noopener">💬 WhatsApp 聯絡船家</a>`
        : '<span class="cp-muted-note">此船家團已滿員</span>';
    } else if (!isFull) {
      actions = `<button type="button" class="btn btn-primary cp-btn" data-cp-action="apply" data-id="${esc(item.id)}">申請加入（選 1–2 位）</button>`;
    } else {
      actions = '<span class="cp-muted-note">此團已滿員</span>';
    }

    const reportBtn = !item.can_manage && !isCancelled
      ? `<button type="button" class="cp-icon-link" data-cp-action="report" data-id="${esc(item.id)}" aria-label="檢舉呢個拼船團">檢舉</button>`
      : '';

    return `<article class="ui-glass-card cp-card${isFull ? ' is-full' : ''}${isCancelled ? ' is-cancelled' : ''}${highlightId === item.id ? ' cp-highlight' : ''}" data-cp-id="${esc(item.id)}">
      <div class="cp-card-top">
        <span class="cp-badge ${isBoat ? 'cp-badge-boat' : 'cp-badge-angler'}">${isBoat ? '🚤 船家直開' : '🎣 釣友夾船'}</span>
        ${item.merchant_name ? `<span class="cp-merchant-tag">${esc(item.merchant_name)}</span>` : ''}
        <span class="cp-spacer"></span>
        ${statusPillHtml(item)}
      </div>

      <h3 class="cp-date">${esc(dateLine)}</h3>

      <dl class="cp-facts">
        <div><dt>碼頭</dt><dd>📍 ${esc(item.pier)} · ${esc(item.region)}</dd></div>
        <div><dt>釣法</dt><dd>🎣 ${esc(item.method)}</dd></div>
        <div><dt>預計</dt><dd>💰 ${esc(priceText)}</dd></div>
      </dl>

      ${item.notes ? `<p class="cp-notes">${esc(item.notes)}</p>` : ''}

      <div class="cp-progress-wrap" aria-label="報名進度">
        <div class="cp-progress-head">
          <span>已報 <strong>${booked} / ${total}</strong> 位</span>
          <span>${isCancelled ? '已取消' : (isFull ? '已滿員' : `仲差 ${item.remaining_seats} 位`)}</span>
        </div>
        <div class="cp-progress-track"><span class="cp-progress-fill" style="width:${pct}%"></span></div>
      </div>

      <div class="cp-card-meta">
        <span>發起：${esc(item.host_name)}</span>
        ${item.my_booking?.status === 'declined' ? '<span class="cp-declined-tag">上次申請未獲確認</span>' : ''}
        ${reportBtn}
      </div>

      <div class="cp-actions">${actions}</div>
    </article>`;
  }

  async function renderTab(container, opts = {}) {
    if (!container) return;
    const screen = {
      container,
      filter: opts.filter || pendingFilter || 'all', // all | boat_direct | angler_share | mine
      region: opts.region || '',
      items: [],
      highlightId: opts.highlightId || pendingHighlightId || null
    };
    pendingHighlightId = null;
    pendingFilter = null;
    activeScreen = screen;

    const prefill = opts.prefillBoat || pendingPrefillBoat;
    pendingPrefillBoat = null;

    container.innerHTML = `
      <div class="cp-toolbar">
        <div class="cp-filters" role="group" aria-label="拼船分類篩選">
          <button type="button" class="filter-chip ${screen.filter === 'all' ? 'active' : ''}" data-cp-filter="all" aria-pressed="${screen.filter === 'all'}">全部</button>
          <button type="button" class="filter-chip ${screen.filter === 'boat_direct' ? 'active' : ''}" data-cp-filter="boat_direct" aria-pressed="${screen.filter === 'boat_direct'}">船家直開</button>
          <button type="button" class="filter-chip ${screen.filter === 'angler_share' ? 'active' : ''}" data-cp-filter="angler_share" aria-pressed="${screen.filter === 'angler_share'}">釣友夾船</button>
          <button type="button" class="filter-chip ${screen.filter === 'mine' ? 'active' : ''}" data-cp-filter="mine" aria-pressed="${screen.filter === 'mine'}">我的</button>
        </div>
        <div class="cp-controls">
          <select class="cp-region-select" aria-label="按地區篩選">
            <option value="">全部地區</option>
            ${REGIONS.map(r => `<option value="${esc(r)}"${screen.region === r ? ' selected' : ''}>${esc(r)}</option>`).join('')}
          </select>
          <button type="button" class="btn btn-primary cp-create-btn" data-cp-action="open-create">＋ 發起拼船</button>
        </div>
      </div>
      <div class="cp-list" role="region" aria-label="拼船列表">
        <p class="com-status" role="status">載入拼船團中…</p>
      </div>
      <p class="cp-disclaimer" role="note">⚠️ 拼船安全：釣港只提供資訊配對，唔代收訂金或費用；切勿向未核實身份嘅陌生人預付大額訂金。出海前請確認船隻牌照、保險、救生衣及天文台天氣信號。</p>
    `;

    container.onclick = event => handleContainerClick(event, screen);
    const regionSelect = container.querySelector('.cp-region-select');
    regionSelect.onchange = () => {
      screen.region = regionSelect.value;
      loadList(screen);
    };

    await loadList(screen);

    if (prefill && screen === activeScreen && container.isConnected) {
      openCreateModal(screen, prefill);
    }
  }

  async function loadList(screen) {
    if (screen !== activeScreen || !screen.container.isConnected) return;
    const listEl = screen.container.querySelector('.cp-list');
    if (!listEl) return;
    listEl.innerHTML = '<p class="com-status" role="status">載入拼船團中…</p>';

    try {
      const args = {
        p_kind: (screen.filter === 'boat_direct' || screen.filter === 'angler_share') ? screen.filter : null,
        p_region: screen.region || null,
        p_merchant_id: null,
        p_mine: screen.filter === 'mine'
      };
      const rows = await callRpc('carpool_list', args) || [];
      if (screen !== activeScreen || !listEl.isConnected) return;
      screen.items = Array.isArray(rows) ? rows : [];
      syncTabPendingDot(screen.items);

      if (!screen.items.length) {
        const emptyText = screen.filter === 'mine'
          ? '你暫時未發起或報名任何拼船團'
          : (screen.region || screen.filter !== 'all' ? '呢個篩選條件暫時未有拼船團' : '暫時未有進行中嘅拼船團');
        listEl.innerHTML = `<section class="ui-glass-card cp-empty">
          <p class="cp-empty-title">${esc(emptyText)}</p>
          <p class="cp-empty-sub">差 1–2 位夾船費？30 秒發帖搵釣友，確認後先交換 WhatsApp。</p>
          <div class="cp-empty-actions">
            <button type="button" class="btn btn-primary" data-cp-action="open-create">＋ 發起拼船</button>
            <button type="button" class="btn btn-outline" data-cp-action="go-boats">睇船家名錄</button>
          </div>
        </section>`;
        return;
      }

      listEl.innerHTML = screen.items.map(it => cardHtml(it, screen.highlightId)).join('');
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
      if (next !== screen.filter) {
        screen.filter = next;
        screen.container.querySelectorAll('button[data-cp-filter]').forEach(btn => {
          const active = btn.dataset.cpFilter === next;
          btn.classList.toggle('active', active);
          btn.setAttribute('aria-pressed', String(active));
        });
        loadList(screen);
      }
      return;
    }

    const btn = event.target.closest('button[data-cp-action]');
    if (!btn || btn.disabled) return;
    const action = btn.dataset.cpAction;
    const id = btn.dataset.id;

    if (action === 'retry') { loadList(screen); return; }
    if (action === 'go-boats') {
      if (typeof window.switchView === 'function') window.switchView('shops');
      return;
    }
    if (action === 'open-create') { openCreateModal(screen, null); return; }
    if (action === 'apply') {
      const item = screen.items.find(x => x.id === id);
      if (item) openApplyModal(screen, item);
      return;
    }
    if (action === 'manage') { openManageModal(screen, id); return; }
    if (action === 'seats') {
      const item = screen.items.find(x => x.id === id);
      if (item) openSeatsModal(screen, item);
      return;
    }
    if (action === 'withdraw') {
      handleWithdraw(screen, btn.dataset.bookingId, btn.dataset.confirmed === '1', btn);
      return;
    }
    if (action === 'report') {
      const item = screen.items.find(x => x.id === id);
      if (item) openReportModal(item);
    }
  }

  async function openCreateModal(screen, prefillBoat) {
    if (!currentUser()) {
      toast('請先登入帳戶再發起拼船');
      return;
    }
    let myBoats = [];
    try {
      const res = await callRpc('carpool_my_merchant_boats');
      if (Array.isArray(res)) myBoats = res;
    } catch (_) {}

    const canBoatDirect = isAdmin() || myBoats.length > 0;
    const defaultKind = (canBoatDirect && prefillBoat && myBoats.some(b => b.id === prefillBoat.id))
      ? 'boat_direct'
      : 'angler_share';
    const prefillPier = prefillBoat?.departure_pier?.trim() || prefillBoat?.departure?.trim() || '';
    const prefillRegion = REGIONS.includes(prefillBoat?.region) ? prefillBoat.region : '西貢';
    const prefillMethod = (prefillBoat?.methods && prefillBoat.methods[0]) || METHODS[0];
    const prefillPrice = prefillBoat?.price_from != null ? String(prefillBoat.price_from) : '';
    const prefillTotal = prefillBoat?.capacity != null ? Math.min(30, Math.max(2, Number(prefillBoat.capacity))) : 6;
    const prefillNotes = prefillBoat?.name && defaultKind === 'angler_share' ? `預定船家：${prefillBoat.name}` : '';

    const dlg = getDialog();
    dlg.innerHTML = `<form class="cp-form">
      <h2>發起拼船</h2>
      <div class="com-dialog-body cp-dialog-body">
        ${canBoatDirect ? `
          <div class="cp-field">
            <span class="cp-label">拼船身分</span>
            <div class="cp-seg-mini" role="group" aria-label="拼船身分">
              <button type="button" class="filter-chip ${defaultKind === 'angler_share' ? 'active' : ''}" data-kind-opt="angler_share">🎣 釣友夾船</button>
              <button type="button" class="filter-chip ${defaultKind === 'boat_direct' ? 'active' : ''}" data-kind-opt="boat_direct">🚤 船家直開</button>
            </div>
            <input type="hidden" name="kind" value="${defaultKind}">
          </div>
          <label class="cp-field cp-boat-picker"${defaultKind === 'boat_direct' ? '' : ' hidden'}>
            <span class="cp-label">選擇認證船家（自動帶入資料）</span>
            <select name="merchant_id">
              <option value="">— 選擇船家 —</option>
              ${myBoats.map(b => `<option value="${esc(b.id)}"${prefillBoat?.id === b.id ? ' selected' : ''}>${esc(b.name)}（${esc(b.region)}）</option>`).join('')}
            </select>
          </label>
          ${isAdmin() ? `<label class="cp-field cp-mode-picker"${defaultKind === 'boat_direct' ? '' : ' hidden'}>
            <span class="cp-label">報名方式</span>
            <select name="booking_mode">
              <option value="in_app">App 內申請 → 團長確認後交換 WhatsApp</option>
              <option value="whatsapp_direct">一撳直連船家 WhatsApp（代未綁定船家發團）</option>
            </select>
          </label>` : ''}
        ` : `
          <input type="hidden" name="kind" value="angler_share">
          ${prefillBoat?.id ? `<input type="hidden" name="merchant_id" value="${esc(prefillBoat.id)}">` : ''}
          <p class="cp-role-hint">🎣 將以「釣友夾船」發佈${prefillBoat?.name ? `（目標船家：${esc(prefillBoat.name)}）` : ''}；確認申請後雙方先會睇到 WhatsApp。</p>
        `}

        <div class="cp-row-2">
          <label class="cp-field">
            <span class="cp-label">出發日期 *</span>
            <input type="date" name="trip_date" required min="${todayHkIso(0)}" max="${todayHkIso(90)}" value="${todayHkIso(2)}">
          </label>
          <label class="cp-field">
            <span class="cp-label">地區 *</span>
            <select name="region" required>
              ${REGIONS.map(r => `<option value="${esc(r)}"${r === prefillRegion ? ' selected' : ''}>${esc(r)}</option>`).join('')}
            </select>
          </label>
        </div>

        <label class="cp-field">
          <span class="cp-label">出發時間 *</span>
          <input type="text" name="time_range" required maxlength="40" value="07:00–16:00" placeholder="例：07:00–16:00">
          <div class="cp-presets">
            ${TIME_PRESETS.map(p => `<button type="button" class="cp-preset-chip" data-time-val="${esc(p.value)}">${esc(p.label)}</button>`).join('')}
          </div>
        </label>

        <div class="cp-row-2">
          <label class="cp-field">
            <span class="cp-label">上落船碼頭 *</span>
            <input type="text" name="pier" required maxlength="60" value="${esc(prefillPier)}" placeholder="例：西貢碼頭">
          </label>
          <label class="cp-field">
            <span class="cp-label">釣法 *</span>
            <select name="method" required>
              ${METHODS.map(m => `<option value="${esc(m)}"${m === prefillMethod ? ' selected' : ''}>${esc(m)}</option>`).join('')}
            </select>
          </label>
        </div>

        <div class="cp-row-2">
          <label class="cp-field">
            <span class="cp-label">人均預計費用（HKD）*</span>
            <input type="number" name="price_per_person" required min="0" max="50000" step="10" value="${esc(prefillPrice)}" placeholder="450">
          </label>
          <label class="cp-field">
            <span class="cp-label">費用說明（選填）</span>
            <input type="text" name="price_note" maxlength="40" placeholder="例：包生蝦／冰水">
          </label>
        </div>

        <div class="cp-row-2">
          <label class="cp-field">
            <span class="cp-label">全船總人數 *</span>
            <input type="number" name="total_seats" required min="2" max="30" value="${prefillTotal}">
          </label>
          <label class="cp-field">
            <span class="cp-label">現已有幾位（含自己）*</span>
            <input type="number" name="external_booked_seats" required min="0" max="29" value="${defaultKind === 'boat_direct' ? 0 : 2}">
          </label>
        </div>

        <label class="cp-field">
          <span class="cp-label">聯絡 WhatsApp *（確認後先顯示俾對方）</span>
          <input type="tel" name="whatsapp" required maxlength="20" inputmode="tel" value="${esc(savedWa())}" placeholder="例：91234567">
        </label>

        <label class="cp-field">
          <span class="cp-label">補充備註（選填，限 120 字）</span>
          <textarea name="notes" rows="2" maxlength="120" placeholder="例：新手歡迎、請自備救生衣及暈浪丸">${esc(prefillNotes)}</textarea>
        </label>

        <label class="cp-check">
          <input type="checkbox" name="agree" required>
          <span>我明白釣港只提供拼船配對資訊，唔參與收費或預約；並會留意 App 內鈴鐺通知及時回覆申請。</span>
        </label>
        <p class="com-error" role="alert"></p>
      </div>
      <div class="com-dialog-actions">
        <button type="button" class="btn btn-outline" data-close>取消</button>
        <button type="submit" class="btn btn-primary">發佈拼船團</button>
      </div>
    </form>`;

    const form = dlg.querySelector('form');
    const errEl = form.querySelector('.com-error');
    form.querySelector('[data-close]').onclick = () => dlg.close();

    form.querySelectorAll('[data-time-val]').forEach(chip => {
      chip.onclick = () => { form.elements.time_range.value = chip.dataset.timeVal; };
    });

    if (canBoatDirect) {
      const kindInput = form.elements.kind;
      const boatPicker = form.querySelector('.cp-boat-picker');
      const modePicker = form.querySelector('.cp-mode-picker');
      const merchantSel = form.elements.merchant_id;

      const applyBoatFields = boatId => {
        const boat = myBoats.find(b => b.id === boatId);
        if (!boat) return;
        if (REGIONS.includes(boat.region)) form.elements.region.value = boat.region;
        if (boat.pier) form.elements.pier.value = boat.pier;
        if (boat.price_from != null) form.elements.price_per_person.value = boat.price_from;
        if (boat.capacity != null) form.elements.total_seats.value = Math.min(30, Math.max(2, boat.capacity));
        if (boat.whatsapp) form.elements.whatsapp.value = boat.whatsapp;
        if (boat.methods?.length && METHODS.includes(boat.methods[0])) form.elements.method.value = boat.methods[0];
      };

      form.querySelectorAll('[data-kind-opt]').forEach(btn => {
        btn.onclick = () => {
          const k = btn.dataset.kindOpt;
          kindInput.value = k;
          form.querySelectorAll('[data-kind-opt]').forEach(b => b.classList.toggle('active', b === btn));
          if (boatPicker) boatPicker.hidden = k !== 'boat_direct';
          if (modePicker) modePicker.hidden = k !== 'boat_direct';
          if (k === 'boat_direct' && myBoats.length === 1 && merchantSel) {
            merchantSel.value = myBoats[0].id;
            applyBoatFields(myBoats[0].id);
          }
        };
      });

      if (merchantSel) {
        merchantSel.onchange = () => applyBoatFields(merchantSel.value);
        if (defaultKind === 'boat_direct' && merchantSel.value) applyBoatFields(merchantSel.value);
      }
    }

    form.onsubmit = async e => {
      e.preventDefault();
      errEl.textContent = '';
      const total = parseInt(form.elements.total_seats.value, 10);
      const booked = parseInt(form.elements.external_booked_seats.value, 10);
      const price = parseInt(form.elements.price_per_person.value, 10);
      if (!Number.isFinite(total) || !Number.isFinite(booked) || booked >= total || booked < 0) {
        errEl.textContent = '現有人數必須細過全船總人數（至少留 1 個空位）。';
        return;
      }
      const submitBtn = form.querySelector('[type="submit"]');
      submitBtn.disabled = true;
      try {
        const wa = form.elements.whatsapp.value.trim();
        const kind = form.elements.kind.value;
        const merchantId = form.elements.merchant_id?.value || null;
        const bookingMode = (kind === 'boat_direct' && form.elements.booking_mode)
          ? form.elements.booking_mode.value
          : 'in_app';

        const newId = await callRpc('carpool_create', {
          p_kind: kind,
          p_trip_date: form.elements.trip_date.value,
          p_time_range: form.elements.time_range.value.trim(),
          p_region: form.elements.region.value,
          p_pier: form.elements.pier.value.trim(),
          p_method: form.elements.method.value,
          p_price_per_person: Number.isFinite(price) ? price : 0,
          p_price_note: form.elements.price_note.value.trim(),
          p_total_seats: total,
          p_external_booked_seats: booked,
          p_whatsapp: wa,
          p_notes: form.elements.notes.value.trim(),
          p_merchant_id: merchantId || null,
          p_booking_mode: bookingMode
        });
        rememberWa(wa);
        dlg.close();
        toast('已發佈拼船團！');
        if (screen) {
          screen.highlightId = newId;
          await loadList(screen);
        }
      } catch (err) {
        errEl.textContent = errorMessage(err, '未能發佈拼船團，請檢查資料再試。');
        submitBtn.disabled = false;
      }
    };

    dlg.showModal();
  }

  function openApplyModal(screen, item) {
    if (!currentUser()) {
      toast('請先登入帳戶再申請加入');
      return;
    }
    const maxSeats = Math.min(2, Math.max(1, Number(item.remaining_seats) || 1));
    const dlg = getDialog();
    dlg.innerHTML = `<form class="cp-form">
      <h2>申請加入拼船</h2>
      <div class="com-dialog-body cp-dialog-body">
        <div class="cp-summary-box">
          <strong>${esc(formatTripDate(item.trip_date, item.time_range))}</strong>
          <span>📍 ${esc(item.pier)} · 🎣 ${esc(item.method)} · 仲差 ${item.remaining_seats} 位</span>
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
          <small class="cp-hint">🔒 電話唔會公開，只喺團長確認你嘅申請後先會互相睇到。</small>
        </label>

        <label class="cp-field">
          <span class="cp-label">給團長嘅簡短備註（選填，限 40 字）</span>
          <input type="text" name="note" maxlength="40" placeholder="例：自備架生／新手想借竿">
        </label>

        <p class="cp-anti-scam">⚠️ 防騙提醒：釣港唔經 App 收費，切勿向未核實身份嘅陌生人轉帳大額訂金。</p>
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
      } catch (err) {
        errEl.textContent = errorMessage(err, '未能送出申請，請再試。');
        submitBtn.disabled = false;
      }
    };

    dlg.showModal();
  }

  async function openManageModal(screen, carpoolId) {
    const dlg = getDialog();
    dlg.innerHTML = `<div class="cp-form">
      <h2>管理報名名單</h2>
      <div class="com-dialog-body cp-dialog-body"><p class="com-status" role="status">載入名單中…</p></div>
      <div class="com-dialog-actions"><button type="button" class="btn btn-outline" data-close>關閉</button></div>
    </div>`;
    dlg.querySelector('[data-close]').onclick = () => dlg.close();
    dlg.showModal();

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
        const waMsg = `你好！我係 ${detail.trip_date} ${detail.pier} 拼船團嘅團長，已經確認咗你嘅位置，我哋喺度夾細節。`;

        body.innerHTML = `
          <div class="cp-summary-box">
            <strong>${esc(formatTripDate(detail.trip_date, detail.time_range))} · ${esc(detail.pier)}</strong>
            <span>已報 ${detail.booked_seats} / ${detail.total_seats} 位（船外／自留 ${detail.external_booked_seats} 位＋App 已確認 ${detail.confirmed_seats} 位）</span>
          </div>

          <section class="cp-m-sec">
            <h3>待確認申請（${pending.length}）</h3>
            ${pending.length ? pending.map(b => `<div class="cp-bk-row">
              <div class="cp-bk-info">
                <strong>${esc(b.applicant_name)} · ${b.seats} 位</strong>
                <small>${relativeTime(b.created_at)}${b.note ? ' · ' + esc(b.note) : ''}</small>
              </div>
              <div class="cp-bk-btns">
                <button type="button" class="btn btn-primary cp-btn-sm" data-bk-act="confirm" data-bk-id="${esc(b.id)}">確認</button>
                <button type="button" class="btn btn-outline cp-btn-sm" data-bk-act="decline" data-bk-id="${esc(b.id)}">婉拒</button>
              </div>
            </div>`).join('') : '<p class="cp-muted-note">暫時未有待確認申請。</p>'}
          </section>

          <section class="cp-m-sec">
            <h3>已確認團員（${confirmed.length}）</h3>
            ${confirmed.length ? confirmed.map(b => {
              const href = waHref(b.whatsapp, waMsg);
              return `<div class="cp-bk-row">
                <div class="cp-bk-info">
                  <strong>${esc(b.applicant_name)} · ${b.seats} 位</strong>
                  <small>${b.note ? esc(b.note) : '已確認留位'}</small>
                </div>
                <div class="cp-bk-btns">
                  ${href ? `<a class="btn btn-primary cp-btn-sm cp-wa-btn" href="${esc(href)}" target="_blank" rel="noopener">💬 WhatsApp</a>` : ''}
                  <button type="button" class="btn btn-outline cp-btn-sm" data-bk-act="remove" data-bk-id="${esc(b.id)}">移除</button>
                </div>
              </div>`;
            }).join('') : '<p class="cp-muted-note">暫時未有已確認嘅 App 團員。</p>'}
          </section>

          ${detail.status !== 'cancelled' ? `<section class="cp-m-sec cp-danger-zone">
            <button type="button" class="btn btn-outline cp-btn-danger" data-cp-cancel-trip>取消整個拼船團</button>
          </section>` : '<p class="cp-cancel-note">此團已取消</p>'}
          <p class="com-error" role="alert"></p>
        `;

        const errEl = body.querySelector('.com-error');
        body.querySelectorAll('[data-bk-act]').forEach(btn => {
          btn.onclick = async () => {
            const act = btn.dataset.bkAct;
            if (act === 'remove' && !confirm('確定將呢位團員移出名單並釋放位數？對方會收到通知。')) return;
            btn.disabled = true;
            errEl.textContent = '';
            try {
              await callRpc('carpool_respond', { p_booking_id: btn.dataset.bkId, p_action: act });
              toast(act === 'confirm' ? '已確認！雙方現可睇到 WhatsApp。' : act === 'decline' ? '已婉拒該申請' : '已移除並釋放位數');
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

  function openSeatsModal(screen, item) {
    const maxExt = Math.max(0, item.total_seats - (Number(item.confirmed_seats) || 0));
    const dlg = getDialog();
    dlg.innerHTML = `<form class="cp-form">
      <h2>調整位數／截團</h2>
      <div class="com-dialog-body cp-dialog-body">
        <p class="cp-role-hint">如果喺 WhatsApp 或船外收咗熟客，可直接調高「船外已佔位數」避免超賣；或者一鍵手動截團。</p>
        <div class="cp-summary-box">
          <strong>全船上限：${item.total_seats} 位</strong>
          <span>App 內已確認：${item.confirmed_seats} 位 · 目前剩餘：${item.remaining_seats} 位</span>
        </div>
        <label class="cp-field">
          <span class="cp-label">船外已佔／自留位數（0–${maxExt}）</span>
          <input type="number" name="ext" min="0" max="${maxExt}" value="${item.external_booked_seats}" required>
        </label>
        <div class="cp-quick-row">
          <button type="button" class="btn btn-outline" data-quick-full="1">一鍵截團（標記滿員）</button>
          ${item.status === 'full' && maxExt > 0 ? '<button type="button" class="btn btn-outline" data-quick-full="0">釋放 1 位重新開放</button>' : ''}
        </div>
        <p class="com-error" role="alert"></p>
      </div>
      <div class="com-dialog-actions">
        <button type="button" class="btn btn-outline" data-close>取消</button>
        <button type="submit" class="btn btn-primary">儲存位數</button>
      </div>
    </form>`;

    const form = dlg.querySelector('form');
    const errEl = form.querySelector('.com-error');
    form.querySelector('[data-close]').onclick = () => dlg.close();

    async function save(ext, manualFull = null) {
      errEl.textContent = '';
      try {
        await callRpc('carpool_update_seats', {
          p_carpool_id: item.id,
          p_external_booked: ext,
          p_manual_full: manualFull
        });
        dlg.close();
        toast('已更新剩餘位數');
        await loadList(screen);
      } catch (err) {
        errEl.textContent = errorMessage(err);
      }
    }

    form.querySelectorAll('[data-quick-full]').forEach(btn => {
      btn.onclick = () => save(null, btn.dataset.quickFull === '1');
    });
    form.onsubmit = e => {
      e.preventDefault();
      save(parseInt(form.elements.ext.value, 10), null);
    };

    dlg.showModal();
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
    if (!currentUser()) { toast('請先登入帳戶'); return; }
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
    dlg.showModal();
  }

  function openCreateForBoat(merchantRow) {
    if (!currentUser()) {
      toast('請先登入帳戶再發起拼船');
      if (typeof window.switchView === 'function') window.switchView('community');
      return;
    }
    pendingPrefillBoat = merchantRow || null;
    if (window.community?.openCarpool) {
      window.community.openCarpool(null, merchantRow);
    } else if (typeof window.switchView === 'function') {
      window.switchView('community');
    }
  }

  async function renderMerchantSection(container, merchantRow) {
    if (!container || !merchantRow || merchantRow.type !== 'boat') return;
    container.innerHTML = `
      <div class="cp-mer-head">
        <h2>🚤 近期拼船團</h2>
        <button type="button" class="btn btn-outline cp-mer-create" data-cp-mer-create>搵人夾呢位船家嘅船</button>
      </div>
      <div class="cp-mer-list"><p class="cp-muted-note">載入近期拼船團…</p></div>
    `;
    container.querySelector('[data-cp-mer-create]').onclick = () => openCreateForBoat(merchantRow);

    const listEl = container.querySelector('.cp-mer-list');
    try {
      const rows = await callRpc('carpool_list', {
        p_kind: null, p_region: null, p_merchant_id: merchantRow.id, p_mine: false
      }) || [];
      if (!listEl.isConnected) return;
      if (!rows.length) {
        listEl.innerHTML = '<p class="cp-muted-note">呢位船家暫時未有開緊嘅拼船團，你可以一撳上面掣搵釣友一齊夾！</p>';
        return;
      }
      listEl.innerHTML = rows.slice(0, 5).map(item => `
        <div class="cp-mer-item">
          <div class="cp-mer-item-info">
            <span class="cp-badge ${item.kind === 'boat_direct' ? 'cp-badge-boat' : 'cp-badge-angler'}">${item.kind === 'boat_direct' ? '船家直開' : '釣友夾船'}</span>
            <strong>${esc(formatTripDate(item.trip_date, item.time_range))}</strong>
            <small>🎣 ${esc(item.method)} · 約 $${HK_NUM.format(item.price_per_person || 0)}/位 · ${item.remaining_seats > 0 ? `仲差 ${item.remaining_seats} 位` : '已滿員'}</small>
          </div>
          <button type="button" class="btn btn-primary cp-btn-sm" data-cp-mer-open="${esc(item.id)}">查看</button>
        </div>
      `).join('');
      listEl.querySelectorAll('[data-cp-mer-open]').forEach(btn => {
        btn.onclick = () => {
          pendingHighlightId = btn.dataset.cpMerOpen;
          if (window.community?.openCarpool) window.community.openCarpool(btn.dataset.cpMerOpen, null);
        };
      });
    } catch (err) {
      if (!listEl.isConnected) return;
      listEl.innerHTML = '<p class="cp-muted-note">拼船功能準備中，你可以直接用上面按鈕聯絡船家。</p>';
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
