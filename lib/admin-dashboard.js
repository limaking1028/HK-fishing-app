/* The existing management views and actions are shared with this overview. */
const DASH_SHORTCUTS = {
  reports: ['檢舉處理', 'shield', 'reports', '宗待處理'],
  feedback: ['意見回饋', 'chat', 'feedback', '則新意見'],
  community: ['釣港圈管理', 'users', 'posts', '篇今日新帖'],
  users: ['用戶管理', 'users', 'registrations', '人今日註冊'],
  catches: ['魚獲管理', 'fish'],
  trips: ['行程管理', 'trip'],
  monitor: ['系統監察', 'pulse'],
  merchants: ['商戶管理', 'store']
};
const DASH_DEFAULT = ['reports', 'feedback', 'community', 'users'];
const DASH_REVIEWS = [
  ['weight', '重量王者', '核對磅相', 'lbp-card', '黃腳鱲'],
  ['species', '品種王者', '確認首次上榜魚種', 'spp-card', '石狗公'],
  ['bulk', '大量魚獲', '同一行程、同一魚種超過 30 條', 'bulk-card', '三刀']
];
const dashN = value => Number.isFinite(value) ? value.toLocaleString('zh-HK') : '—';
const dashTime = value => new Date(value).toLocaleTimeString('zh-HK', {timeZone:'Asia/Hong_Kong', hour:'2-digit', minute:'2-digit', hour12:false});
function dashShortcuts() {
  try {
    const saved = JSON.parse(localStorage.getItem('adm_dashboard_shortcuts'));
    if (saved?.length === 4 && new Set(saved).size === 4 && saved.every(k => Object.prototype.hasOwnProperty.call(DASH_SHORTCUTS, k))) return saved;
  } catch (_) {}
  return DASH_DEFAULT;
}
function dashSaveShortcuts(form) {
  const chosen = [...new FormData(form).getAll('shortcut')];
  if (chosen.length !== 4) {
    form.querySelector('[role=status]').textContent = '請選擇四個捷徑。';
    return;
  }
  try { localStorage.setItem('adm_dashboard_shortcuts', JSON.stringify(chosen)); }
  catch (_) { form.querySelector('[role=status]').textContent = '此瀏覽器無法儲存設定。'; return; }
  dashRenderShortcuts();
  $('dash-custom').querySelector('summary').focus();
}
function dashRenderShortcuts() {
  const selected = dashShortcuts();
  $('dash-shortcuts').innerHTML = selected.map(key => {
    const [name, icon, field, unit] = DASH_SHORTCUTS[key];
    const value = S.dashboard?.[field];
    const secondary = key === 'community' && Number.isFinite(S.dashboard?.community_reports)
      ? ' · '+dashN(S.dashboard.community_reports)+' 宗待處理檢舉' : '';
    return '<button type="button" class="dash-link" onclick="go(\''+key+'\')">'+ic(icon)+'<span><b>'+name+'</b>'
      +(value == null ? '' : '<small>'+dashN(value)+' '+unit+secondary+'</small>')+'</span></button>';
  }).join('');
  $('dash-custom').innerHTML = '<summary>自訂捷徑</summary><form onsubmit="event.preventDefault();dashSaveShortcuts(this)">'
    +'<div class="dash-options">'+Object.entries(DASH_SHORTCUTS).map(([key, [name]]) =>
      '<label><input type="checkbox" name="shortcut" value="'+key+'" '+(selected.includes(key)?'checked':'')+'> '+name+'</label>').join('')
    +'</div><button class="btn sm pri">儲存捷徑</button> <small role="status"></small></form>';
  $('dash-custom').open = false;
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
  const avg = complete.length ? Math.round(complete.reduce((sum, r) => sum+r.u, 0)/complete.length) : null;
  target.innerHTML = '<p class="hint">'+(avg === null ? '' : '前 '+complete.length+' 個完整日平均 '+dashN(avg)+' 人 · ')+'香港時間，今日仍在累計</p>'
    +'<div class="dash-bars" aria-hidden="true">'+rows.map((r,i)=>{
      const label = esc(r.d)+' · '+dashN(r.u)+' 人';
      const tick = r.d === today ? '今日' : i % Math.ceil(rows.length/5) === 0 && i < rows.length-2 ? esc(r.d.slice(5)) : '';
      const height = r.u == null ? 0 : Math.max(2, Math.round(r.u/max*100));
      return '<div title="'+label+'" class="'+(r.d===today?'today':'')+'"><i style="height:'+height+'%"></i><small>'+tick+'</small></div>';
    }).join('')+'</div><details class="dash-data"><summary>查看每日數字</summary><dl>'
    + rows.map(r => '<dt>'+esc(r.d)+'</dt><dd>'+dashN(r.u)+'</dd>').join('')+'</dl></details>';
}
function dashStoreSummary(stores) {
  const apple = stores?.apple, google = stores?.google;
  if (!apple && !google) return ['—', '尚未接駁商店數據'];
  if (apple && !google) return [dashN(apple.total), 'App Store · 截至 '+apple.day];
  if (!apple || apple.day !== google?.day) return ['—', '兩店同日數據齊備後顯示合計'];
  return [dashN(apple.total + google.total), '截至 '+apple.day+' · 兩店合計'];
}
function dashOpenReview(section) {
  S.reviewSection = section;
  go('review');
}
function dashPending(data) {
  const reviews = DASH_REVIEWS.map(([key]) => data?.reviews?.[key]);
  return reviews.every(Number.isFinite) ? reviews.reduce((a,b) => a+b, 0) : data?.pending;
}
function dashRender() {
  const target = $('dashboard-v2');
  if (!target) return;
  const d = S.dashboard;
  const [downloads, storeNote] = dashStoreSummary(d?.stores);
  const pending = dashPending(d);
  const today = d?.daily?.find(row=>row.d===d.day);
  const metrics = [
    ['store', '累計首次下載', downloads, storeNote, "document.getElementById('dash-stores').scrollIntoView({block:'center'});document.getElementById('dash-stores').open=true;document.querySelector('#dash-stores summary').focus()"],
    ['pulse', '目前在線', dashN(d?.online), d?.online == null ? '暫未取得在線數據' : '近 2 分鐘有使用回報', "document.getElementById('dash-status').focus()"],
    ['chart', '今日上線', dashN(today?.u), '已登入帳戶 · 每日去重', "go('usage')"],
    ['shield', '待審核', dashN(pending), '魚獲審核工作件數', "dashOpenReview(null)"],
    ['users', '註冊用戶', dashN(d?.users_total), '累計註冊帳戶', "usersDrill('all')"],
    ['cal', '今日總時長', dashN(today?.minutes_total), '分鐘 · 香港時間', "go('usage')"],
    ['chart', '今日平均時長', dashN(today?.minutes_average), '分鐘／今日活躍帳戶', "go('usage')"]
  ];
  target.innerHTML = '<p class="hint" id="dash-status" tabindex="-1">'+(d?.as_of ? '香港時間 '+esc(dashTime(d.as_of))+' 更新' : '部分數據暫未能載入')+'</p>'
    + '<div class="dash-grid">'+metrics.map(([icon,label,value,note,action],i)=>
      '<button type="button" class="card dash-metric'+(icon==='shield'?' dash-metric-pending':'')+'" onclick="'+action+'"><span>'+label+'<i>'+ic(icon)+'</i></span><b '+(i===1?'id="dash-online"':'')+'>'+value+'</b><small>'+esc(note)+'</small></button>').join('')+'</div>'
    + '<div class="dash-mid"><section class="card dash-trend"><div class="dash-head"><h2>每日上線人數</h2><div class="dash-range" aria-label="顯示日數">'
    + [7,14,30].map(n=>'<button class="btn sm" data-dash-days="'+n+'" onclick="dashChart('+n+')">'+n+' 日</button>').join('')
    + '</div></div><div id="dash-chart"></div></section>'
    + '<section class="card dash-review"><div class="dash-head"><h2>審核中心</h2><button class="btn sm" onclick="dashOpenReview(null)">全部待審</button></div>'
    + DASH_REVIEWS.map(([key,label,note,section,fish])=>'<button type="button" class="dash-link dash-queue" onclick="dashOpenReview(\''+section+'\')"><img alt="" src="photos/'+fish+'.webp"><span><b>'+label+'</b><small>'+note+'</small></span><strong>'+dashN(d?.reviews?.[key])+'</strong>'+ic('chev-r')+'</button>').join('')
    + '</section></div><section class="card"><h2>常用功能</h2><div class="dash-grid dash-tools" id="dash-shortcuts"></div><details id="dash-custom"></details></section>'
    + '<details class="card dash-stores" id="dash-stores"><summary>商店下載明細</summary><dl>'
    + [['apple','App Store 首次下載'],['google','Google Play 首次安裝用戶']].map(([key,label])=>{
      const store = d?.stores?.[key];
      return '<dt>'+label+'</dt><dd>'+(store ? dashN(store.total)+' · 截至 '+esc(store.day) : key === 'google' ? '未上線' : '未接駁')+'</dd>';
    }).join('')+'</dl><p class="hint">兩店合計未有跨平台去重。</p></details>';
  dashChart();
  dashRenderShortcuts();
}
async function dashLoad(target) {
  let data;
  try { data = await rpc('admin_dashboard_v2'); }
  catch (error) {
    if (!missingRPC(error)) throw error;
    const [usageResult, badgeResult] = await Promise.allSettled([rpc('admin_usage'), rpc('admin_badges')]);
    const usage = usageResult.value;
    const badges = badgeResult.value;
    if (!usage && !badges && [usageResult,badgeResult].some(r=>r.status==='rejected' && !missingRPC(r.reason))) {
      throw [usageResult,badgeResult].find(r=>r.status==='rejected' && !missingRPC(r.reason)).reason;
    }
    const today = hkDateStr(0);
    data = {
      day: today,
      as_of: usage ? new Date().toISOString() : null,
      daily: usage ? Array.from({length:14}, (_,i) => {
        const d = hkDateStr(i-13);
        const reported = usage.daily?.find(r=>r.d===d)?.u ?? (d===today ? usage.dau_today : null);
        return {d, u: reported ?? (usage.tracking_since && d >= usage.tracking_since ? 0 : null)};
      }) : [],
      pending: badges?.pending_reviews,
      feedback: badges?.new_feedback
    };
  }
  if ($('dashboard-v2') !== target) return;
  if (!data) throw new Error('未能載入營運數據。');
  S.dashboard = data;
  const pending = dashPending(data);
  if (Number.isFinite(pending)) S.pending = pending;
  if (Number.isFinite(data.feedback)) S.fbNew = data.feedback;
  renderNav();
  if (!data.reviews) {
    target.dataset.range = '14';
    if (S.dashDays > 14) S.dashDays = 14;
  }
  dashRender();
}
