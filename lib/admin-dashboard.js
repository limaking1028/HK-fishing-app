/* 釣港後台新版首頁：3 層優先級排版 + 語意配色 + 頁面進入次數與停留時間 + 備份與 Gmail 提醒中心 */

const DASH_BACKUP_JOBS = [
  { key: 'db-daily', label: '資料庫每日備份', schedule: '每日 04:00', maxHours: 30 },
  { key: 'photos-weekly', label: '相片每週增量備份', schedule: '逢週日 05:00', maxHours: 216 },
  { key: 'restore-test-monthly', label: '每月還原測試', schedule: '每月 1 號 10:00', maxHours: 840 }
];

const DASH_PAGE_META = {
  quick_trip:        { label: '快速釣魚',       tag: '核心動作', featured: true },
  record_catch:      { label: '記錄魚獲',       tag: '核心動作', featured: true },
  home:              { label: '首頁',           tag: '頁面' },
  weather:           { label: '天氣潮汐',       tag: '頁面' },
  pokedex:           { label: '魚類百科',       tag: '頁面' },
  community_feed:    { label: '釣港圈動態',     tag: '頁面' },
  leaderboard:       { label: '全港排行榜',     tag: '頁面' },
  community_stories: { label: '釣友故事',       tag: '頁面' },
  shops:             { label: '漁具店・船家',   tag: '頁面' },
  my_catches:        { label: '我的魚獲',       tag: '頁面' },
  trips:             { label: '釣魚行程',       tag: '頁面' },
  my_trips:          { label: '我的行程歷史',   tag: '頁面' },
  my_stats:          { label: '我的統計',       tag: '頁面' },
  map:               { label: '釣點地圖',       tag: '頁面' }
};

const dashN = value => Number.isFinite(Number(value)) ? Number(value).toLocaleString('zh-HK') : '—';

const dashTime = value => value
  ? new Date(value).toLocaleTimeString('zh-HK', { timeZone: 'Asia/Hong_Kong', hour: '2-digit', minute: '2-digit', hour12: false })
  : '—';

const dashDateTime = value => {
  if (!value) return '未有紀錄';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('sv-SE', { timeZone: 'Asia/Hong_Kong' }).slice(0, 16);
};

function dashDur(seconds) {
  const s = Math.round(Number(seconds) || 0);
  if (s <= 0) return '0 秒';
  if (s < 60) return s + ' 秒';
  const m = Math.floor(s / 60);
  const rem = s % 60;
  if (m < 60) return rem ? m + ' 分 ' + rem + ' 秒' : m + ' 分鐘';
  const h = Math.floor(m / 60);
  const rm = m % 60;
  return rm ? h + ' 小時 ' + rm + ' 分' : h + ' 小時';
}

function dashBackupState(job, record) {
  if (!record || !record.ran_at) {
    return { tone: 'neutral', text: '尚未回報', detail: job.schedule };
  }
  const ageHours = (Date.now() - Date.parse(record.ran_at)) / 3600000;
  if (record.status === 'failure') {
    return { tone: 'danger', text: '備份失敗', detail: dashDateTime(record.ran_at) };
  }
  if (Number.isFinite(ageHours) && ageHours > job.maxHours) {
    return { tone: 'warn', text: '逾時未更新', detail: dashDateTime(record.ran_at) };
  }
  return { tone: 'live', text: '成功', detail: dashDateTime(record.ran_at) };
}

function dashStoreSummary(stores) {
  const apple = stores?.apple;
  const google = stores?.google;
  if (!apple && !google) return { total: '—', note: '尚未接駁商店數據', detail: 'App Store 未同步 · Android 封測中' };
  if (apple && !google) {
    return {
      total: dashN(apple.total),
      note: 'App Store 首次下載 · 截至 ' + apple.day,
      detail: 'Android（Google Play）封測中，尚未上線'
    };
  }
  if (apple && google && apple.day === google.day) {
    return {
      total: dashN(apple.total + google.total),
      note: 'App Store + Google Play · 截至 ' + apple.day,
      detail: 'iOS ' + dashN(apple.total) + ' · Android ' + dashN(google.total)
    };
  }
  const latest = apple || google;
  return {
    total: dashN(latest.total),
    note: (apple ? 'App Store' : 'Google Play') + ' · 截至 ' + latest.day,
    detail: '兩店同日數據齊備後顯示合計'
  };
}

function dashPendingCounts(data) {
  const reviews = Number.isFinite(data?.reviews?.weight)
    ? (data.reviews.weight || 0) + (data.reviews.species || 0) + (data.reviews.bulk || 0)
    : (data?.pending || 0);
  const reports = (data?.reports || 0) + (data?.community_reports || 0);
  const feedback = data?.feedback || 0;
  return { reviews, reports, feedback, total: reviews + reports + feedback };
}

function dashRenderBackupBlock(backups) {
  let hasFail = false;
  let hasWarn = false;
  let hasAny = false;
  const rows = DASH_BACKUP_JOBS.map(job => {
    const rec = backups?.[job.key] || null;
    if (rec) hasAny = true;
    const st = dashBackupState(job, rec);
    if (st.tone === 'danger') hasFail = true;
    else if (st.tone === 'warn') hasWarn = true;
    return '<div class="ops-row">'
      + '<div class="ops-row-main"><b>' + esc(job.label) + '</b><small>' + esc(st.detail) + '</small></div>'
      + '<span class="sem-pill ' + st.tone + '">' + esc(st.text) + '</span>'
      + '</div>';
  }).join('');

  const cardTone = hasFail ? 'tone-danger' : hasWarn ? 'tone-warn' : hasAny ? 'tone-live' : 'tone-neutral';
  const badge = hasFail ? '<span class="sem-pill danger">需要檢查</span>'
    : hasWarn ? '<span class="sem-pill warn">逾時提醒</span>'
    : hasAny ? '<span class="sem-pill live">全部正常</span>'
    : '<span class="sem-pill neutral">待接駁</span>';

  return '<section class="ops-box ' + cardTone + '">'
    + '<div class="ops-head"><div class="ops-title">' + ic('shield') + '<span>Google Drive 釣港備份</span>' + badge + '</div>'
    + '<button type="button" class="link-btn" onclick="goSub(\'monitor\',\'ops\')">查看歷史</button></div>'
    + '<div class="ops-list">' + rows + '</div>'
    + '</section>';
}

function dashRenderGmailBlock(gmail) {
  const synced = !!(gmail && gmail.checked_at);
  const unread = synced ? Number(gmail.unread_count || 0) : null;
  const msgs = Array.isArray(gmail?.latest_messages) ? gmail.latest_messages.slice(0, 3) : [];
  const cardTone = !synced ? 'tone-neutral' : unread > 0 ? 'tone-warn' : 'tone-live';
  const badge = !synced
    ? '<span class="sem-pill neutral">未接駁同步</span>'
    : unread > 0
      ? '<span class="sem-pill warn">' + dashN(unread) + ' 封新郵件</span>'
      : '<span class="sem-pill live">暫無新郵件</span>';

  let body = '';
  if (!synced) {
    body = '<p class="ops-empty">尚未收到 Gmail 同步狀態。設定 Google Apps Script 後，每 10 分鐘自動檢查並顯示未讀主旨。</p>';
  } else if (unread === 0) {
    body = '<p class="ops-ok-note">收件箱清零 · 最後檢查於香港時間 ' + esc(dashDateTime(gmail.checked_at)) + '</p>';
  } else {
    body = '<ul class="gmail-list">' + (msgs.length ? msgs.map(m =>
      '<li><b>' + esc(m.subject || '（無主旨）') + '</b>'
      + '<small>' + esc(m.from || '') + (m.received_at ? ' · ' + esc(dashDateTime(m.received_at)) : '') + '</small></li>'
    ).join('') : '<li><b>有 ' + dashN(unread) + ' 封未讀郵件</b><small>最後檢查 ' + esc(dashDateTime(gmail.checked_at)) + '</small></li>') + '</ul>'
    + '<p class="ops-meta">最後檢查：' + esc(dashDateTime(gmail.checked_at)) + '</p>';
  }

  return '<section class="ops-box ' + cardTone + '">'
    + '<div class="ops-head"><div class="ops-title">' + ic('mail') + '<span>釣港 Gmail</span>' + badge + '</div>'
    + '<a class="link-btn" href="https://mail.google.com/mail/?authuser=fishport1028@gmail.com" target="_blank" rel="noopener noreferrer">開啟 Gmail ↗</a></div>'
    + body
    + '</section>';
}

function dashRenderPageAnalytics() {
  const box = $('dash-pages-body');
  if (!box) return;
  const days = S.dashPageDays || 7;
  const sortBy = S.dashPageSort || 'visits';
  document.querySelectorAll('[data-page-days]').forEach(b => b.setAttribute('aria-pressed', +b.dataset.pageDays === days));
  document.querySelectorAll('[data-page-sort]').forEach(b => b.setAttribute('aria-pressed', b.dataset.pageSort === sortBy));

  if (S.pageAnalyticsError) {
    box.innerHTML = '<div class="dash-empty-box"><p>' + esc(S.pageAnalyticsError) + '</p></div>';
    return;
  }
  const pa = S.pageAnalytics;
  if (!pa) {
    box.innerHTML = '<p class="hint">載入頁面數據中…</p>';
    return;
  }
  const rows = (pa.pages || []).slice().sort((a, b) =>
    sortBy === 'seconds' ? (b.seconds - a.seconds || b.visits - a.visits) : (b.visits - a.visits || b.seconds - a.seconds)
  );
  const summary = '<div class="pa-summary">'
    + '<span>總進入次數 <b>' + dashN(pa.total_visits) + '</b> 次</span>'
    + '<span>總停留時間 <b>' + esc(dashDur(pa.total_seconds)) + '</b></span>'
    + (pa.tracking_since ? '<span class="pa-since">由 ' + esc(pa.tracking_since) + ' 開始統計（不含管理員及測試帳戶）</span>' : '')
    + '</div>';

  if (!rows.length) {
    box.innerHTML = summary + '<div class="dash-empty-box"><b>此區間暫無頁面行為記錄</b><p>用戶打開新版網頁版或 iOS App 切換頁面、使用「快速釣魚」或「記錄魚獲」後，數據會自動在此累積。</p></div>';
    return;
  }

  const maxVal = Math.max(1, ...rows.map(r => sortBy === 'seconds' ? (r.seconds || 0) : (r.visits || 0)));
  const items = rows.map((r, idx) => {
    const meta = DASH_PAGE_META[r.page] || { label: r.page, tag: '頁面' };
    const val = sortBy === 'seconds' ? (r.seconds || 0) : (r.visits || 0);
    const pct = Math.max(3, Math.round(val * 100 / maxVal));
    const rankCls = idx < 3 ? ' top-rank' : '';
    const featCls = meta.featured ? ' is-featured' : '';
    return '<div class="pa-row' + featCls + '">'
      + '<div class="pa-label"><span class="pa-rank' + rankCls + '">' + (idx + 1) + '</span>'
      + '<b>' + esc(meta.label) + '</b>'
      + (meta.featured ? '<span class="sem-pill active">重點功能</span>' : '')
      + '</div>'
      + '<div class="pa-bar-wrap"><div class="pa-bar"><i style="width:' + pct + '%"></i></div></div>'
      + '<div class="pa-metrics">'
      + '<span class="pa-m-primary">' + dashN(r.visits) + ' 次</span>'
      + '<span class="pa-m-sub">總 ' + esc(dashDur(r.seconds)) + ' · 平均 ' + esc(dashDur(r.avg_sec_per_visit)) + '/次 · ' + dashN(r.users) + ' 人</span>'
      + '</div></div>';
  }).join('');

  box.innerHTML = summary + '<div class="pa-list">' + items + '</div>';
}

async function dashLoadPageAnalytics(days = S.dashPageDays || 7) {
  S.dashPageDays = days;
  S.pageAnalyticsError = null;
  document.querySelectorAll('[data-page-days]').forEach(b => b.setAttribute('aria-pressed', +b.dataset.pageDays === days));
  const box = $('dash-pages-body');
  if (box) box.innerHTML = '<p class="hint">載入中…</p>';
  try {
    const data = await rpc('admin_page_analytics', { p_days: days });
    if (S.tab !== 'overview' || S.dashPageDays !== days) return;
    S.pageAnalytics = data;
    dashRenderPageAnalytics();
  } catch (error) {
    if (S.tab !== 'overview') return;
    S.pageAnalytics = null;
    S.pageAnalyticsError = missingRPC(error)
      ? '尚未執行 migration-admin-redesign.sql，請先套用資料庫升級以啟用各頁進入次數與停留時間統計。'
      : '未能載入頁面統計：' + error.message;
    dashRenderPageAnalytics();
  }
}

function dashSortPages(mode) {
  S.dashPageSort = mode;
  dashRenderPageAnalytics();
}

function dashChart(days = S.dashDays || 14) {
  S.dashDays = days;
  const target = $('dash-chart');
  if (!target) return;
  document.querySelectorAll('[data-dash-days]').forEach(b => b.setAttribute('aria-pressed', +b.dataset.dashDays === days));
  const rows = (S.dashboard?.daily || []).slice(-days);
  const today = S.dashboard?.day;
  if (!rows.some(r => Number.isFinite(r.u))) {
    target.innerHTML = '<p class="hint">暫無可顯示嘅使用記錄。</p>';
    return;
  }
  const max = Math.max(1, ...rows.map(r => r.u ?? 0));
  const complete = rows.filter(r => r.d !== today && Number.isFinite(r.u));
  const avg = complete.length ? Math.round(complete.reduce((sum, r) => sum + r.u, 0) / complete.length) : null;
  target.innerHTML = '<p class="hint">' + (avg === null ? '' : '前 ' + complete.length + ' 個完整日平均 ' + dashN(avg) + ' 人 · ') + '香港時間，今日仍在累計</p>'
    + '<div class="dash-bars" aria-hidden="true">' + rows.map((r, i) => {
      const label = esc(r.d) + ' · ' + dashN(r.u) + ' 人' + (r.minutes_average != null ? ' · 平均 ' + r.minutes_average + ' 分鐘' : '');
      const tick = r.d === today ? '今日' : i % Math.ceil(rows.length / 6) === 0 && i < rows.length - 1 ? esc(r.d.slice(5)) : '';
      const height = r.u == null ? 0 : Math.max(3, Math.round(r.u / max * 100));
      return '<div title="' + label + '" class="' + (r.d === today ? 'today' : '') + '"><i style="height:' + height + '%"></i><small>' + tick + '</small></div>';
    }).join('') + '</div><details class="dash-data"><summary>查看每日詳細數字</summary><div class="tw" style="margin-top:10px;box-shadow:none;border:1px solid var(--bd)"><table class="t"><thead><tr><th>日期</th><th>上線人數</th><th>總停留（分鐘）</th><th>人均（分鐘）</th></tr></thead><tbody>'
    + rows.slice().reverse().map(r => '<tr><td class="first">' + esc(r.d) + '</td><td class="num">' + dashN(r.u) + '</td><td class="num">' + dashN(r.minutes_total) + '</td><td class="num">' + dashN(r.minutes_average) + '</td></tr>').join('')
    + '</tbody></table></div></details>';
}

function dashRender() {
  const target = $('dashboard-v2');
  if (!target) return;
  const d = S.dashboard || {};
  const today = d.daily?.find(row => row.d === d.day) || {};
  const store = dashStoreSummary(d.stores);
  const pending = dashPendingCounts(d);
  const winMin = d.online_window_minutes || 5;

  const legend = '<div class="sem-legend" aria-label="顏色語意圖例">'
    + '<span><i class="dot live"></i>即時在線／正常</span>'
    + '<span><i class="dot active"></i>活躍與頁面行為</span>'
    + '<span><i class="dot growth"></i>用戶規模增長</span>'
    + '<span><i class="dot warn"></i>新郵件／待處理</span>'
    + '<span><i class="dot danger"></i>異常警報</span>'
    + '<span class="sp"></span>'
    + '<span class="dash-updated" id="dash-status" tabindex="-1">' + (d.as_of ? '香港時間 ' + esc(dashTime(d.as_of)) + ' 更新' : '部分數據暫未能載入') + '</span>'
    + '</div>';

  /* 第 1 層：即時狀態（大卡） + 運維提醒中心（Gmail & Google Drive 備份） */
  const tier1 = '<section class="dash-tier dash-tier-1" aria-label="即時監控與運維提醒">'
    + '<div class="hero-metrics">'
    + '<article class="hero-card sem-live">'
    + '<div class="hero-top"><span class="hero-lbl"><i class="pulse-dot" aria-hidden="true"></i>目前在線</span><span class="hero-ic">' + ic('pulse') + '</span></div>'
    + '<div class="hero-val" id="dash-online">' + dashN(d.online) + '</div>'
    + '<div class="hero-sub">近 ' + esc(winMin) + ' 分鐘有活躍回報（已登入用戶）</div>'
    + '</article>'
    + '<article class="hero-card sem-active is-clickable" role="button" tabindex="0" onclick="goSub(\'analytics\',\'usage\')" onkeydown="if(event.key===\'Enter\'||event.key===\' \'){event.preventDefault();goSub(\'analytics\',\'usage\')}">'
    + '<div class="hero-top"><span class="hero-lbl">今日上線</span><span class="hero-ic">' + ic('chart') + '</span></div>'
    + '<div class="hero-val">' + dashN(today.u) + '</div>'
    + '<div class="hero-sub">人均 <b>' + dashN(today.minutes_average) + ' 分鐘</b> · 合計 ' + dashN(today.minutes_total) + ' 分</div>'
    + '</article>'
    + '</div>'
    + '<div class="ops-stack">'
    + dashRenderGmailBlock(d.gmail)
    + dashRenderBackupBlock(d.backups)
    + '</div>'
    + '</section>';

  /* 第 2 層：核心增長與待辦中卡 */
  const regSub = (Number.isFinite(d.registrations) ? '今日 +' + dashN(d.registrations) : '')
    + (Number.isFinite(d.registrations_7d) ? ' · 近 7 日 +' + dashN(d.registrations_7d) : '');
  const pendingTone = pending.total > 0 ? 'sem-warn' : 'sem-live';

  const tier2 = '<section class="dash-tier dash-tier-2" aria-label="核心規模與待辦">'
    + '<button type="button" class="mid-card sem-growth" onclick="usersDrill(\'all\')">'
    + '<div class="mid-top"><span>註冊人數</span><i>' + ic('users') + '</i></div>'
    + '<strong class="mid-val">' + dashN(d.users_total) + '</strong>'
    + '<small class="mid-sub">' + esc(regSub || '累計正式註冊帳戶') + '</small>'
    + '</button>'
    + '<div class="mid-card sem-growth">'
    + '<div class="mid-top"><span>APP 下載人數</span><i>' + ic('store') + '</i></div>'
    + '<strong class="mid-val">' + esc(store.total) + '</strong>'
    + '<small class="mid-sub">' + esc(store.note) + '</small>'
    + '<small class="mid-meta">' + esc(store.detail) + '</small>'
    + '</div>'
    + '<div class="mid-card ' + pendingTone + '">'
    + '<div class="mid-top"><span>待處理事項</span><i>' + ic('shield') + '</i></div>'
    + '<strong class="mid-val">' + dashN(pending.total) + '</strong>'
    + '<div class="pending-links">'
    + '<button type="button" class="mini-pill" onclick="goSub(\'review\',\'weight\')">審核 <b>' + dashN(pending.reviews) + '</b></button>'
    + '<button type="button" class="mini-pill" onclick="goSub(\'review\',\'reports\')">檢舉 <b>' + dashN(pending.reports) + '</b></button>'
    + '<button type="button" class="mini-pill" onclick="go(\'feedback\')">意見 <b>' + dashN(pending.feedback) + '</b></button>'
    + '</div>'
    + '</div>'
    + '</section>';

  /* 第 3 層：App 各頁／功能進入次數與停留時間（主分析卡） + 每日上線趨勢 */
  const tier3 = '<section class="dash-tier dash-tier-3" aria-label="用戶行為分析">'
    + '<section class="card pa-card">'
    + '<div class="dash-head">'
    + '<div><h2>App 頁面與功能使用分析</h2><p class="hint" style="margin:2px 0 0">追蹤用戶進入各頁面、快速釣魚及記錄魚獲嘅次數與停留時間</p></div>'
    + '<div class="pa-controls">'
    + '<div class="seg-group" role="group" aria-label="統計期間">'
    + [[1, '今日'], [7, '近 7 日'], [30, '近 30 日']].map(([n, l]) =>
      '<button type="button" class="btn sm" data-page-days="' + n + '" onclick="dashLoadPageAnalytics(' + n + ')">' + l + '</button>'
    ).join('')
    + '</div>'
    + '<div class="seg-group" role="group" aria-label="排序方式">'
    + '<button type="button" class="btn sm" data-page-sort="visits" onclick="dashSortPages(\'visits\')">按次數</button>'
    + '<button type="button" class="btn sm" data-page-sort="seconds" onclick="dashSortPages(\'seconds\')">按停留時間</button>'
    + '</div>'
    + '</div></div>'
    + '<div id="dash-pages-body"></div>'
    + '</section>'
    + '<section class="card trend-card">'
    + '<div class="dash-head">'
    + '<div><h2>每日上線人數趨勢</h2><p class="hint" style="margin:2px 0 0">每日不重複登入並使用 App 嘅正式用戶數</p></div>'
    + '<div class="seg-group" role="group" aria-label="顯示日數">'
    + [7, 14, 30].map(n => '<button type="button" class="btn sm" data-dash-days="' + n + '" onclick="dashChart(' + n + ')">' + n + ' 日</button>').join('')
    + '</div></div>'
    + '<div id="dash-chart"></div>'
    + '</section>'
    + '</section>';

  target.innerHTML = legend + tier1 + tier2 + tier3;
  dashChart();
  dashRenderPageAnalytics();
}

async function dashLoad(target) {
  let data;
  const pageDays = S.dashPageDays || 7;
  const [dashRes, pageRes] = await Promise.allSettled([
    rpc('admin_dashboard_v2'),
    rpc('admin_page_analytics', { p_days: pageDays })
  ]);

  if (dashRes.status === 'fulfilled') {
    data = dashRes.value;
  } else if (missingRPC(dashRes.reason)) {
    const [usageResult, badgeResult] = await Promise.allSettled([rpc('admin_usage'), rpc('admin_badges')]);
    const usage = usageResult.value;
    const badges = badgeResult.value;
    if (!usage && !badges && [usageResult, badgeResult].some(r => r.status === 'rejected' && !missingRPC(r.reason))) {
      throw [usageResult, badgeResult].find(r => r.status === 'rejected' && !missingRPC(r.reason)).reason;
    }
    const today = hkDateStr(0);
    data = {
      day: today,
      as_of: usage ? new Date().toISOString() : null,
      daily: usage ? Array.from({ length: 14 }, (_, i) => {
        const d = hkDateStr(i - 13);
        const reported = usage.daily?.find(r => r.d === d)?.u ?? (d === today ? usage.dau_today : null);
        return { d, u: reported ?? (usage.tracking_since && d >= usage.tracking_since ? 0 : null) };
      }) : [],
      pending: badges?.pending_reviews,
      feedback: badges?.new_feedback
    };
  } else {
    throw dashRes.reason;
  }

  if (pageRes.status === 'fulfilled') {
    S.pageAnalytics = pageRes.value;
    S.pageAnalyticsError = null;
  } else {
    S.pageAnalytics = null;
    S.pageAnalyticsError = missingRPC(pageRes.reason)
      ? '尚未執行 migration-admin-redesign.sql，套用後即可查看各頁進入次數與停留時間。'
      : '未能載入頁面統計：' + pageRes.reason.message;
  }

  if ($('dashboard-v2') !== target) return;
  if (!data) throw new Error('未能載入營運數據。');
  S.dashboard = data;
  const pending = dashPendingCounts(data);
  if (Number.isFinite(pending.reviews)) S.pending = pending.reviews;
  if (Number.isFinite(pending.reports)) S.reportsPending = pending.reports;
  if (Number.isFinite(data.feedback)) S.fbNew = data.feedback;
  renderNav();
  dashRender();
}
