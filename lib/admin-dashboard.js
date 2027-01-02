/* 釣港後台新版首頁：3 層優先級排版 + 語意配色 + 頁面進入次數與停留時間 + 備份與 Gmail 提醒中心 */

const DASH_BACKUP_JOBS = [
  { key: 'db-daily', label: '資料庫每日備份', schedule: '每日 04:00', maxHours: 30 },
  { key: 'photos-weekly', label: '相片每週增量備份', schedule: '逢週日 05:00', maxHours: 216 },
  { key: 'restore-test-monthly', label: '每月還原測試', schedule: '每月 1 號 10:00', maxHours: 840 }
];

const DASH_PAGE_META = {
  quick_trip:        { label: '快速釣魚',       tag: '核心動作', featured: true },
  record_catch:      { label: '記錄魚獲',       tag: '核心動作', featured: true },
  community_carpool: { label: '拼船大廳',       tag: '核心動作', featured: true },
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

const DASH_BACKUP_SHORT = {
  'db-daily': '每日DB',
  'photos-weekly': '每週相片',
  'restore-test-monthly': '每月還原'
};

const DASH_SRC_LBL = {
  direct: '直接', fb: 'FB', ig: 'IG', yt: 'YT', wa: 'WA',
  threads: 'Threads', tg: 'TG', x: 'X',
  ios_app: 'iOS App', android_app: 'Android', web: '網頁', other: '其他'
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
  const reports = (data?.reports || 0) + (data?.community_reports || 0) + (data?.carpool_reports || 0);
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
  const tab = S.dashAnalyticsTab || 'pages';
  const days = S.dashPageDays || 7;
  const sortBy = S.dashPageSort || 'visits';
  document.querySelectorAll('[data-analytics-tab]').forEach(b => b.setAttribute('aria-pressed', b.dataset.analyticsTab === tab));
  document.querySelectorAll('[data-page-days]').forEach(b => b.setAttribute('aria-pressed', +b.dataset.pageDays === days));
  document.querySelectorAll('[data-page-sort]').forEach(b => b.setAttribute('aria-pressed', b.dataset.pageSort === sortBy));
  const sortGroup = $('dash-page-sort-group');
  if (sortGroup) sortGroup.hidden = tab !== 'pages';

  if (tab === 'entries') {
    dashRenderEntryAnalytics(box);
    return;
  }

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

  const COLLAPSED_LIMIT = 5;
  const expanded = !!S.dashPageExpanded;
  const visibleRows = expanded ? rows : rows.slice(0, COLLAPSED_LIMIT);
  const maxVal = Math.max(1, ...rows.map(r => sortBy === 'seconds' ? (r.seconds || 0) : (r.visits || 0)));
  const items = visibleRows.map((r, idx) => {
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
      + '<span class="pa-m-sub">總 ' + esc(dashDur(r.seconds)) + ' · 平均 ' + esc(dashDur(r.avg_sec_per_visit)) + '/次 · <span class="pa-nowrap">' + dashN(r.users) + ' 人</span></span>'
      + '</div></div>';
  }).join('');

  const toggleBtn = rows.length > COLLAPSED_LIMIT
    ? '<div class="pa-toggle-wrap"><button type="button" class="btn sm pa-toggle-btn" onclick="dashTogglePagesExpand()">'
      + (expanded ? '收起，只顯示前 ' + COLLAPSED_LIMIT + ' 名 ▴' : '展開全部（共 ' + rows.length + ' 項）▾')
      + '</button></div>'
    : '';

  box.innerHTML = summary + '<div class="pa-list">' + items + '</div>' + toggleBtn;
}

function dashTogglePagesExpand() {
  S.dashPageExpanded = !S.dashPageExpanded;
  dashRenderPageAnalytics();
}

function dashSwitchAnalyticsTab(tab) {
  S.dashAnalyticsTab = tab === 'entries' ? 'entries' : 'pages';
  dashRenderPageAnalytics();
}

async function dashLoadPageAnalytics(days = S.dashPageDays || 7) {
  S.dashPageDays = days;
  S.dashEntryDays = days;
  S.pageAnalyticsError = null;
  S.entryAnalyticsError = null;
  document.querySelectorAll('[data-page-days]').forEach(b => b.setAttribute('aria-pressed', +b.dataset.pageDays === days));
  const box = $('dash-pages-body');
  if (box) box.innerHTML = '<p class="hint">載入中…</p>';
  const [pageRes, entryRes] = await Promise.allSettled([
    rpc('admin_page_analytics', { p_days: days }),
    rpc('admin_entry_analytics', { p_days: days })
  ]);
  if (S.tab !== 'overview' || S.dashPageDays !== days) return;
  if (pageRes.status === 'fulfilled') {
    S.pageAnalytics = pageRes.value;
    S.pageAnalyticsError = null;
  } else {
    S.pageAnalytics = null;
    S.pageAnalyticsError = missingRPC(pageRes.reason)
      ? '尚未執行 migration-admin-redesign.sql，請先套用資料庫升級以啟用各頁進入次數與停留時間統計。'
      : '未能載入頁面統計：' + pageRes.reason.message;
  }
  if (entryRes.status === 'fulfilled') {
    S.entryAnalytics = entryRes.value;
    S.entryAnalyticsError = null;
  } else {
    S.entryAnalytics = null;
    S.entryAnalyticsError = missingRPC(entryRes.reason)
      ? '尚未執行 migration-entry-click-analytics.sql，喺 Supabase 執行後即可查看拼船入口對比與關鍵動作點擊統計。'
      : '未能載入入口統計：' + entryRes.reason.message;
  }
  dashRenderPageAnalytics();
}

function dashSortPages(mode) {
  S.dashPageSort = mode;
  dashRenderPageAnalytics();
}

const DASH_ENTRY_CARPOOL = [
  { key: 'carpool_from_home',      label: '首頁「拼船大廳」大掣',   tone: 'home' },
  { key: 'carpool_from_community', label: '釣港圈「拼船」分頁',     tone: 'comm' },
  { key: 'carpool_from_merchant',  label: '船家專頁／通知直入',     tone: 'mer' }
];
const DASH_ENTRY_GROWTH = [
  { key: 'ai_home_open',         label: '首頁「AI 即時認魚」點擊',   tag: 'V1.9 AI' },
  { key: 'ai_home_to_record',    label: 'AI 認魚 →「記錄呢條魚」',  tag: 'V1.9 轉化' },
  { key: 'ai_home_donate_sample',label: 'AI 認魚 → 順手捐相訓練',    tag: 'V1.9 AI' },
  { key: 'ai_share_wa_poster',   label: 'AI 認魚 → 分享鑑定卡 WhatsApp', tag: 'V1.9 分享' },
  { key: 'ai_share_wa_bonus',    label: 'AI 額滿 → WhatsApp 分享解鎖',   tag: 'V1.9 分享' },
  { key: 'map_public_spot_open', label: '地圖點開「公開釣點」詳情',  tag: 'V1.9 地圖' },
  { key: 'map_spot_start_trip',  label: '公開釣點 →「在此位置開行程」',tag: 'V1.9 轉化' },
  { key: 'map_spot_nav',         label: '公開釣點 →「一鍵導航」',    tag: 'V1.9 地圖' },
  { key: 'ai_from_home',         label: '首頁「AI 舊相上傳」掣',     tag: 'AI 共創' },
  { key: 'ai_from_pokedex',      label: '魚類百科「貢獻魚相」掣',    tag: 'AI 共創' },
  { key: 'cel_view_rank',        label: '上榜喜報「查看排名」掣',    tag: '喜報引流' },
  { key: 'cel_share_wa',         label: '上榜喜報「WhatsApp 分享」', tag: '病毒分享' },
  { key: 'guest_browse_click',   label: '登入頁「先免登入瀏覽」掣',  tag: '訪客轉化' }
];

function dashRenderEntryAnalytics(targetBox) {
  const box = targetBox || $('dash-pages-body');
  if (!box) return;

  if (S.entryAnalyticsError) {
    box.innerHTML = '<div class="dash-empty-box"><p>' + esc(S.entryAnalyticsError) + '</p></div>';
    return;
  }
  const ea = S.entryAnalytics;
  if (!ea) {
    box.innerHTML = '<p class="hint">載入入口點擊數據中…</p>';
    return;
  }
  const map = new Map((ea.entries || []).map(r => [r.entry, Number(r.clicks) || 0]));
  const carpoolRows = DASH_ENTRY_CARPOOL.map(item => ({ ...item, clicks: map.get(item.key) || 0 }));
  const carpoolTotal = carpoolRows.reduce((s, r) => s + r.clicks, 0);
  const growthRows = DASH_ENTRY_GROWTH.map(item => ({ ...item, clicks: map.get(item.key) || 0 }));
  const growthMax = Math.max(1, ...growthRows.map(r => r.clicks));

  const summary = '<div class="pa-summary">'
    + '<span>區間總點擊 <b>' + dashN(ea.total_clicks) + '</b> 次</span>'
    + '<span>拼船入口合計 <b>' + dashN(carpoolTotal) + '</b> 次</span>'
    + (ea.tracking_since ? '<span class="pa-since">由 ' + esc(ea.tracking_since) + ' 開始統計（不含管理員）</span>' : '<span class="pa-since">已啟用追蹤，等待用戶點擊累積</span>')
    + '</div>';

  const stackSegs = carpoolTotal > 0
    ? carpoolRows.filter(r => r.clicks > 0).map(r => {
        const pct = Math.max(4, Math.round(r.clicks * 100 / carpoolTotal));
        return '<span class="ea-seg is-' + r.tone + '" style="width:' + pct + '%" title="' + esc(r.label) + '：' + r.clicks + ' 次"></span>';
      }).join('')
    : '<span class="ea-seg is-empty" style="width:100%"></span>';

  const carpoolPanel = '<div class="ea-panel">'
    + '<div class="ea-panel-head"><h3>拼船大廳入口分流對比</h3><span class="hint">' + (carpoolTotal > 0 ? '共 ' + dashN(carpoolTotal) + ' 次點擊' : '暫未有拼船入口點擊') + '</span></div>'
    + '<div class="ea-stack-bar" aria-hidden="true">' + stackSegs + '</div>'
    + '<div class="ea-rows">'
    + carpoolRows.map(r => {
        const pct = carpoolTotal > 0 ? Math.round(r.clicks * 100 / carpoolTotal) : 0;
        return '<div class="ea-row">'
          + '<span class="ea-dot is-' + r.tone + '"></span>'
          + '<span class="ea-name">' + esc(r.label) + '</span>'
          + '<strong class="ea-val">' + dashN(r.clicks) + ' 次</strong>'
          + '<span class="ea-pct">' + pct + '%</span>'
          + '</div>';
      }).join('')
    + '</div></div>';

  const growthPanel = '<div class="ea-panel">'
    + '<div class="ea-panel-head"><h3>增長與共創動作點擊</h3><span class="hint">AI 上傳・喜報分享・訪客模式</span></div>'
    + '<div class="ea-rows">'
    + growthRows.map(r => {
        const w = r.clicks > 0 ? Math.max(4, Math.round(r.clicks * 100 / growthMax)) : 0;
        return '<div class="ea-action-row">'
          + '<div class="ea-action-top"><span class="ea-name">' + esc(r.label) + '</span><span class="sem-pill neutral">' + esc(r.tag) + '</span><strong class="ea-val">' + dashN(r.clicks) + ' 次</strong></div>'
          + '<div class="pa-bar"><i style="width:' + w + '%"></i></div>'
          + '</div>';
      }).join('')
    + '</div></div>';

  box.innerHTML = summary + '<div class="ea-grid ea-grid-stack">' + carpoolPanel + growthPanel + '</div>';
}

function dashLoadEntryAnalytics(days = S.dashPageDays || 7) {
  return dashLoadPageAnalytics(days);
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

function dashRenderCompactPending(pending) {
  const tone = pending.total > 0 ? 'tone-warn' : 'tone-live';
  const badge = pending.total > 0
    ? '<span class="sem-pill warn">需要處理</span>'
    : '<span class="sem-pill live">已清零</span>';
  return '<section class="ops-compact ' + tone + '" aria-label="待處理事項">'
    + '<div class="ops-compact-head">'
    + '<div class="ops-compact-title">' + ic('shield') + '<span>待處理事項</span>' + badge + '</div>'
    + '<strong class="ops-compact-count">' + dashN(pending.total) + '</strong>'
    + '</div>'
    + '<div class="ops-compact-body">'
    + '<button type="button" class="mini-pill" onclick="goSub(\'review\',\'weight\')">審核 <b>' + dashN(pending.reviews) + '</b></button>'
    + '<button type="button" class="mini-pill" onclick="goSub(\'review\',\'reports\')">檢舉 <b>' + dashN(pending.reports) + '</b></button>'
    + '<button type="button" class="mini-pill" onclick="go(\'feedback\')">意見 <b>' + dashN(pending.feedback) + '</b></button>'
    + '</div></section>';
}

function dashRenderCompactGmail(gmail) {
  const synced = !!(gmail && gmail.checked_at);
  const unread = synced ? Number(gmail.unread_count || 0) : null;
  const latest = Array.isArray(gmail?.latest_messages) ? gmail.latest_messages[0] : null;
  const tone = !synced ? 'tone-neutral' : unread > 0 ? 'tone-warn' : 'tone-live';
  const badge = !synced
    ? '<span class="sem-pill neutral">未接駁</span>'
    : unread > 0
      ? '<span class="sem-pill warn">' + dashN(unread) + ' 封新郵件</span>'
      : '<span class="sem-pill live">無新郵件</span>';
  let body = '';
  if (!synced) {
    body = '<p class="ops-compact-note">尚未收到 Gmail 同步狀態</p>';
  } else if (unread === 0) {
    body = '<p class="ops-compact-note ok">收件箱清零 · ' + esc(dashTime(gmail.checked_at)) + '</p>';
  } else {
    body = '<p class="ops-compact-note warn" title="' + esc(latest?.subject || '') + '">'
      + esc(latest?.subject || ('有 ' + dashN(unread) + ' 封未讀郵件')) + '</p>';
  }
  return '<section class="ops-compact ' + tone + '" aria-label="釣港 Gmail">'
    + '<div class="ops-compact-head">'
    + '<div class="ops-compact-title">' + ic('mail') + '<span>釣港 Gmail</span>' + badge + '</div>'
    + '<a class="link-btn" href="https://mail.google.com/mail/?authuser=fishport1028@gmail.com" target="_blank" rel="noopener noreferrer">開啟 Gmail ↗</a>'
    + '</div>'
    + '<div class="ops-compact-body">' + body + '</div></section>';
}

function dashRenderCompactBackup(backups) {
  let hasFail = false;
  let hasWarn = false;
  let hasAny = false;
  const pills = DASH_BACKUP_JOBS.map(job => {
    const rec = backups?.[job.key] || null;
    if (rec) hasAny = true;
    const st = dashBackupState(job, rec);
    if (st.tone === 'danger') hasFail = true;
    else if (st.tone === 'warn') hasWarn = true;
    const shortLbl = DASH_BACKUP_SHORT[job.key] || job.label;
    return '<span class="ops-job-pill ' + st.tone + '" title="' + esc(job.label + '：' + st.text + ' · ' + st.detail) + '">'
      + '<i class="ops-job-dot" aria-hidden="true"></i>' + esc(shortLbl) + ' ' + esc(st.text) + '</span>';
  }).join('');
  const tone = hasFail ? 'tone-danger' : hasWarn ? 'tone-warn' : hasAny ? 'tone-live' : 'tone-neutral';
  const badge = hasFail ? '<span class="sem-pill danger">需檢查</span>'
    : hasWarn ? '<span class="sem-pill warn">逾時</span>'
    : hasAny ? '<span class="sem-pill live">正常</span>'
    : '<span class="sem-pill neutral">待接駁</span>';
  return '<section class="ops-compact ' + tone + '" aria-label="Google Drive 釣港備份">'
    + '<div class="ops-compact-head">'
    + '<div class="ops-compact-title">' + ic('shield') + '<span>Drive 備份</span>' + badge + '</div>'
    + '<button type="button" class="link-btn" onclick="goSub(\'monitor\',\'ops\')">查看歷史</button>'
    + '</div>'
    + '<div class="ops-compact-body">' + pills + '</div></section>';
}

function dashAvg7d(daily, today) {
  const rows = (daily || []).filter(r => r.d !== today && Number.isFinite(r.u)).slice(-7);
  if (!rows.length) return null;
  return Math.round(rows.reduce((sum, r) => sum + r.u, 0) / rows.length);
}

function dashFormatSources(bySrc) {
  if (!bySrc || typeof bySrc !== 'object') return '';
  const items = Object.entries(bySrc)
    .filter(([, n]) => Number(n) > 0)
    .sort((a, b) => Number(b[1]) - Number(a[1]))
    .slice(0, 4)
    .map(([src, n]) => esc(DASH_SRC_LBL[src] || src) + ' ' + dashN(n));
  return items.length ? '來源：' + items.join(' · ') : '';
}

function dashRenderDownloadsCard(d) {
  const store = dashStoreSummary(d.stores);
  const ad = d.apple_downloads;
  const hasLatest = !!(ad && ad.latest_day != null && Number.isFinite(Number(ad.latest_count)));
  const shortDay = hasLatest ? String(ad.latest_day).slice(5) : '';
  const deltaTitle = hasLatest && Number.isFinite(Number(ad.prev_count))
    ? '對上一日（' + String(ad.prev_day || '').slice(5) + '）：' + dashN(ad.prev_count)
    : '';
  const pills = hasLatest
    ? '<div class="kpi-pill-row">'
      + '<span class="sem-pill growth" title="' + esc(deltaTitle) + '">' + esc(shortDay) + ' 單日 +' + dashN(ad.latest_count) + '</span>'
      + (Number.isFinite(Number(ad.last_7d)) ? '<span class="sem-pill active">近 7 日 +' + dashN(ad.last_7d) + '</span>' : '')
      + '</div>'
    : '';
  const recentRows = Array.isArray(ad?.recent_days) ? ad.recent_days : [];
  const details = recentRows.length
    ? '<details class="dash-dl-days"><summary>查看近 14 日單日下載明細</summary>'
      + '<div class="dash-dl-grid">'
      + recentRows.map(r => '<div class="dash-dl-item"><span>' + esc(String(r.day || '').slice(5)) + '</span><b>+' + dashN(r.count) + '</b></div>').join('')
      + '</div></details>'
    : '';
  return '<article class="kpi-card sem-growth">'
    + '<div class="kpi-card-top"><span class="kpi-card-lbl">APP 官方下載</span><span class="kpi-card-ic">' + ic('store') + '</span></div>'
    + '<div class="kpi-card-val-row"><strong class="kpi-card-val">' + esc(store.total) + '</strong></div>'
    + '<div class="kpi-card-foot">'
    + pills
    + '<div class="kpi-card-sub">' + esc(store.note) + '</div>'
    + '<div class="kpi-card-meta">' + esc(hasLatest ? '官方報表固定延遲 1–2 日 · ' + store.detail : store.detail) + '</div>'
    + details
    + '</div></article>';
}

function dashRenderDualCard(d) {
  const cp = d.carpool;
  const ai = d.ai_samples;
  const cpBody = cp
    ? '<span class="kpi-dual-sub">招募中 <b>' + dashN(cp.open) + '</b> 團 · 已確認報名 <b>' + dashN(cp.bookings_confirmed) + '</b> 人'
      + (cp.bookings_pending > 0 ? ' · 待確認 ' + dashN(cp.bookings_pending) : '') + '</span>'
    : '<span class="kpi-dual-sub">執行新版後台 SQL 後顯示拼船摘要</span>';
  const aiTotal = Number(ai?.total || 0);
  const aiGoal = Math.max(1, Number(ai?.goal || 3000));
  const aiPct = Math.min(100, Math.round(aiTotal * 100 / aiGoal));
  const aiBody = ai
    ? '<div class="kpi-mini-bar" aria-hidden="true"><i style="width:' + (aiTotal > 0 ? Math.max(3, aiPct) : 0) + '%"></i></div>'
      + '<span class="kpi-dual-sub"><b>' + dashN(aiTotal) + '</b> / ' + dashN(aiGoal) + ' 張 · 今日 +' + dashN(ai.today) + ' · ' + dashN(ai.contributors) + ' 人貢獻</span>'
    : '<span class="kpi-dual-sub">執行新版後台 SQL 後顯示 AI 樣本進度</span>';
  return '<article class="kpi-card sem-active">'
    + '<div class="kpi-card-top"><span class="kpi-card-lbl">拼船與 AI 認魚</span><span class="kpi-card-ic">' + ic('spark') + '</span></div>'
    + '<div class="kpi-dual">'
    + '<div class="kpi-dual-row"><div class="kpi-dual-head"><b>拼船大廳</b>'
    + '<button type="button" class="link-btn" onclick="goSub(\'community\',\'carpool\')">管理拼船 →</button></div>'
    + cpBody + '</div>'
    + '<div class="kpi-dual-row"><div class="kpi-dual-head"><b>AI 認魚系統</b>'
    + '<button type="button" class="link-btn" onclick="goSub(\'records\',\'ai\')">查看樣本 →</button></div>'
    + aiBody + '</div>'
    + '</div></article>';
}

function dashRender() {
  const target = $('dashboard-v2');
  if (!target) return;
  const d = S.dashboard || {};
  const today = d.daily?.find(row => row.d === d.day) || {};
  const pending = dashPendingCounts(d);
  const winMin = d.online_window_minutes || 5;
  const avg7 = dashAvg7d(d.daily, d.day);
  const fo = d.first_opens;
  const foSrc = fo ? dashFormatSources(fo.today_by_src) : '';

  const legend = '<div class="sem-legend" aria-label="顏色語意圖例">'
    + '<span><i class="dot live"></i>即時在線／正常</span>'
    + '<span><i class="dot active"></i>活躍與新功能</span>'
    + '<span><i class="dot growth"></i>獲客與規模增長</span>'
    + '<span><i class="dot warn"></i>待處理／新郵件</span>'
    + '<span><i class="dot danger"></i>異常警報</span>'
    + '<span class="sp"></span>'
    + '<span class="dash-updated" id="dash-status" tabindex="-1">' + (d.as_of ? '香港時間 ' + esc(dashTime(d.as_of)) + ' 更新' : '部分數據暫未能載入') + '</span>'
    + '</div>';

  /* Zone 1：運維狀態列（3 張精簡橫向卡） */
  const tier1 = '<section class="dash-ops-strip" aria-label="待辦與運維狀態">'
    + dashRenderCompactPending(pending)
    + dashRenderCompactGmail(d.gmail)
    + dashRenderCompactBackup(d.backups)
    + '</section>';

  /* Zone 2：核心 KPI 3×2 六宮格 */
  const regSub = (Number.isFinite(d.registrations) ? '今日 +' + dashN(d.registrations) : '')
    + (Number.isFinite(d.registrations_7d) ? ' · 近 7 日 +' + dashN(d.registrations_7d) : '');
  const pushRateTxt = (Number.isFinite(d.push_users) && Number.isFinite(d.users_total) && d.users_total > 0)
    ? (() => {
        const pct = (d.push_users / d.users_total) * 100;
        return ' · 佔 ' + (pct > 0 && pct < 0.1 ? '<0.1' : pct.toFixed(1)) + '%';
      })()
    : '';
  const pushPill = Number.isFinite(d.push_users)
    ? '<div class="kpi-pill-row"><span class="sem-pill live" title="有效已開啟推送通知嘅用戶數（佔已註冊用戶比率）">已開推送 ' + dashN(d.push_users) + ' 人' + pushRateTxt + '</span></div>'
    : '';

  const tier2 = '<section class="dash-kpi-grid" aria-label="核心營運指標">'
    + '<article class="kpi-card sem-live">'
    + '<div class="kpi-card-top"><span class="kpi-card-lbl"><i class="pulse-dot" aria-hidden="true"></i>目前在線</span><span class="kpi-card-ic">' + ic('pulse') + '</span></div>'
    + '<div class="kpi-card-val-row"><strong class="kpi-card-val" id="dash-online">' + dashN(d.online) + '</strong></div>'
    + '<div class="kpi-card-foot">' + pushPill + '<div class="kpi-card-sub">近 ' + esc(winMin) + ' 分鐘有活躍回報（已登入用戶）</div></div>'
    + '</article>'

    + '<article class="kpi-card sem-active is-clickable" role="button" tabindex="0" onclick="goSub(\'analytics\',\'usage\')" onkeydown="if(event.key===\'Enter\'||event.key===\' \'){event.preventDefault();goSub(\'analytics\',\'usage\')}">'
    + '<div class="kpi-card-top"><span class="kpi-card-lbl">今日上線</span><span class="kpi-card-ic">' + ic('chart') + '</span></div>'
    + '<div class="kpi-card-val-row"><strong class="kpi-card-val">' + dashN(today.u) + '</strong></div>'
    + '<div class="kpi-card-foot">'
    + '<div class="kpi-card-sub">人均 <b>' + dashN(today.minutes_average) + ' 分鐘</b> · 合計 ' + dashN(today.minutes_total) + ' 分</div>'
    + (avg7 !== null ? '<div class="kpi-card-meta">近 7 個完整日日均 ' + dashN(avg7) + ' 人</div>' : '')
    + '</div></article>'

    + '<article class="kpi-card sem-growth is-clickable" role="button" tabindex="0" onclick="goSub(\'analytics\',\'promo\')" onkeydown="if(event.key===\'Enter\'||event.key===\' \'){event.preventDefault();goSub(\'analytics\',\'promo\')}">'
    + '<div class="kpi-card-top"><span class="kpi-card-lbl">今日首次開啟（即時新客）</span><span class="kpi-card-ic">' + ic('spark') + '</span></div>'
    + '<div class="kpi-card-val-row"><strong class="kpi-card-val">' + (fo ? dashN(fo.today) : '—') + '</strong></div>'
    + '<div class="kpi-card-foot">'
    + (fo
      ? '<div class="kpi-pill-row"><span class="sem-pill live">零延遲即時</span></div>'
        + '<div class="kpi-card-sub">昨日 <b>+' + dashN(fo.yesterday) + '</b> · 近 7 日 <b>+' + dashN(fo.last_7d) + '</b></div>'
        + '<div class="kpi-card-meta">' + (foSrc || '新安裝／首次開 App（登入前已計）') + '</div>'
      : '<div class="kpi-card-sub">執行新版後台 SQL 後即時顯示</div>')
    + '</div></article>'

    + dashRenderDownloadsCard(d)

    + '<button type="button" class="kpi-card sem-growth is-clickable" onclick="usersDrill(\'all\')">'
    + '<div class="kpi-card-top"><span class="kpi-card-lbl">註冊人數</span><span class="kpi-card-ic">' + ic('users') + '</span></div>'
    + '<div class="kpi-card-val-row"><strong class="kpi-card-val">' + dashN(d.users_total) + '</strong></div>'
    + '<div class="kpi-card-foot">'
    + '<div class="kpi-card-sub">' + esc(regSub || '累計正式註冊帳戶') + '</div>'
    + '<div class="kpi-card-meta">點擊查看用戶清單與活躍排行 →</div>'
    + '</div></button>'

    + dashRenderDualCard(d)
    + '</section>';

  /* Zone 3：App 各頁／功能使用分析（含入口來源點擊分頁） + 每日上線趨勢 */
  const tier3 = '<section class="dash-tier dash-tier-3" aria-label="用戶行為分析">'
    + '<section class="card pa-card">'
    + '<div class="dash-head">'
    + '<div><h2>App 頁面與功能使用分析</h2><p class="hint" style="margin:2px 0 0">追蹤各頁使用排行，或切換分頁查看拼船大廳與重點按鈕入口分流</p></div>'
    + '<div class="pa-controls">'
    + '<div class="seg-group" role="group" aria-label="統計期間">'
    + [[1, '今日'], [7, '近 7 日'], [30, '近 30 日']].map(([n, l]) =>
      '<button type="button" class="btn sm" data-page-days="' + n + '" onclick="dashLoadPageAnalytics(' + n + ')">' + l + '</button>'
    ).join('')
    + '</div>'
    + '</div></div>'
    + '<div class="pa-toolbar">'
    + '<div class="pa-tabs" role="tablist" aria-label="行為分析視角">'
    + '<button type="button" class="btn sm" role="tab" data-analytics-tab="pages" onclick="dashSwitchAnalyticsTab(\'pages\')">頁面使用排行</button>'
    + '<button type="button" class="btn sm" role="tab" data-analytics-tab="entries" onclick="dashSwitchAnalyticsTab(\'entries\')">入口來源點擊</button>'
    + '</div>'
    + '<div class="seg-group" id="dash-page-sort-group" role="group" aria-label="排序方式">'
    + '<button type="button" class="btn sm" data-page-sort="visits" onclick="dashSortPages(\'visits\')">按次數</button>'
    + '<button type="button" class="btn sm" data-page-sort="seconds" onclick="dashSortPages(\'seconds\')">按停留時間</button>'
    + '</div>'
    + '</div>'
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

  const aiLv = S.aiLiveHome;
  const aiCalls = aiLv && !aiLv.missing ? Number(aiLv.today_all_calls ?? aiLv.today_global_calls ?? 0) : null;
  const aiOn = aiLv?.settings?.enabled !== false;
  const aiShortcut = '<button type="button" class="ai-home-shortcut" onclick="goSub(\'records\',\'ai\')">'
    + '<span class="ai-home-shortcut-l">' + ic('spark') + '<b>實時 AI 認魚</b>'
    + (aiLv && !aiLv.missing ? '<span class="sem-pill ' + (aiOn ? 'live' : 'danger') + '">' + (aiOn ? '運作中' : '已暫停') + '</span>' : '')
    + '</span>'
    + '<span class="ai-home-shortcut-r"><span class="ai-home-shortcut-stat">今日總調用 <b>' + (aiCalls != null ? dashN(aiCalls) : '—') + '</b> 次</span><span class="ai-home-shortcut-go">進入監控 →</span></span>'
    + '</button>';

  target.innerHTML = legend + aiShortcut + tier2 + tier1 + tier3;
  dashChart();
  dashRenderPageAnalytics();
}

async function dashLoad(target) {
  let data;
  const pageDays = S.dashPageDays || 7;
  S.dashEntryDays = pageDays;
  const [dashRes, pageRes, entryRes, aiLiveRes] = await Promise.allSettled([
    rpc('admin_dashboard_v2'),
    rpc('admin_page_analytics', { p_days: pageDays }),
    rpc('admin_entry_analytics', { p_days: pageDays }),
    rpc('admin_ai_identify_overview', { p_days: 1 })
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

  if (entryRes.status === 'fulfilled') {
    S.entryAnalytics = entryRes.value;
    S.entryAnalyticsError = null;
  } else {
    S.entryAnalytics = null;
    S.entryAnalyticsError = missingRPC(entryRes.reason)
      ? '尚未執行 migration-entry-click-analytics.sql，喺 Supabase 執行後即可查看拼船入口對比與關鍵動作點擊統計。'
      : '未能載入入口統計：' + entryRes.reason.message;
  }

  if (aiLiveRes.status === 'fulfilled') {
    S.aiLiveHome = aiLiveRes.value;
  } else {
    S.aiLiveHome = missingRPC(aiLiveRes.reason) ? { missing: true } : null;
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
