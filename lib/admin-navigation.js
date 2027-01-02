/* Streamlined quick finder (Ctrl/Cmd+K) and list filtering for the 10-page admin layout. */
const FINDER_ITEMS = [
  ['overview', null, '營運首頁', 'home', '首頁 在線 下載 備份 gmail 郵件 頁面 停留時間'],
  ['review', 'weight', '審核與檢舉 · 重量王者', 'shield', '磅相 批准 重量 審批 審核'],
  ['review', 'species', '審核與檢舉 · 品種王者', 'shield', '品種 新魚種 審核'],
  ['review', 'bulk', '審核與檢舉 · 大量魚獲與紀錄', 'shield', '30條 審核紀錄'],
  ['review', 'reports', '審核與檢舉 · 檢舉處理', 'shield', '舉報 投訴 排行榜 釣港圈檢舉'],
  ['feedback', null, '意見箱', 'chat', '回饋 問題 建議 興趣登記'],
  ['community', 'posts', '釣港圈 · 動態與留言', 'users', '帖文 留言 置頂 精選'],
  ['community', 'carpool', '釣港圈 · 拼船管理與地區設定', 'trip', '拼船 夾船 船家 地區 西貢 流浮山'],
  ['community', 'stories', '釣港圈 · 釣友故事', 'chat', '故事 專訪 編輯 發佈'],
  ['community', 'ops', '釣港圈 · 社群設定與統計', 'spark', '官方公告 違規關鍵字 熱門帖文'],
  ['users', null, '用戶管理', 'users', '會員 帳戶 管理員 停用 測試清理 創始'],
  ['records', 'catches', '魚獲與行程 · 魚獲列表', 'fish', '釣獲 記錄 篩選'],
  ['records', 'photos', '魚獲與行程 · 相片牆', 'photos', '圖片 照片 排除'],
  ['records', 'trips', '魚獲與行程 · 行程紀錄', 'trip', '行程 快照 快速計數'],
  ['records', 'ai', '魚獲與行程 · AI 認魚訓練樣本', 'spark', 'ai 認魚 訓練 魚相 樣本 3000'],
  ['records', 'spots', '魚獲與行程 · 公開釣點管理', 'trip', '公點 釣點 地圖 廁所 交通 上架 下架 實釣'],
  ['business', 'merchants', '商戶與廣告 · 漁具店與船家', 'store', '商戶 船家 漁具店'],
  ['business', 'ads', '商戶與廣告 · 商家廣告位', 'spark', '廣告 橫幅 置頂'],
  ['business', 'lbpromo', '商戶與廣告 · 排行榜贊助與比賽', 'spark', '贊助 獎品 比賽預告'],
  ['analytics', 'usage', '深度分析 · 時段與熱門', 'chart', '活躍 24小時 熱門魚種 熱門釣點'],
  ['analytics', 'promo', '深度分析 · 推廣轉化漏斗', 'chart', '分享 轉化 新用戶 來源'],
  ['analytics', 'insights', '深度分析 · 付費準備', 'coins', '定價 興趣登記 環境數據'],
  ['monitor', 'ops', '系統與提醒 · 備份與 Gmail', 'pulse', 'google drive 備份 db-daily photos-weekly restore gmail 郵件'],
  ['monitor', 'announce', '系統與提醒 · 全 App 公告橫幅', 'alert', '公告 橫幅 通知'],
  ['monitor', 'errors', '系統與提醒 · App 客戶端錯誤', 'alert', '錯誤 error crash bug'],
  ['logs', 'audit', '紀錄與工具 · 管理操作記錄', 'log', '日誌 審計'],
  ['logs', 'names', '紀錄與工具 · 用戶改名紀錄', 'users', '改名 暱稱']
];

function adminFinder() {
  const dialog = document.createElement('dialog');
  dialog.className = 'admin-finder';
  dialog.setAttribute('aria-labelledby', 'finder-heading');
  dialog.innerHTML = '<div class="in"><div class="top"><h3 id="finder-heading">快速前往</h3><span class="sp"></span>'
    + '<button type="button" class="btn sm icon" aria-label="關閉搜尋">' + ic('x') + '</button></div>'
    + '<input type="search" aria-label="搜尋功能" placeholder="輸入關鍵字，例如：備份、Gmail、磅相、廣告、釣友故事" autofocus>'
    + '<div class="finder-results"></div></div>';
  const input = dialog.querySelector('input');
  const results = dialog.querySelector('.finder-results');

  function draw() {
    const term = input.value.trim().toLowerCase();
    results.replaceChildren();
    for (const [tab, sub, label, icon, keywords] of FINDER_ITEMS) {
      if (term && !(label + ' ' + tab + ' ' + (sub || '') + ' ' + keywords).toLowerCase().includes(term)) continue;
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'btn';
      item.innerHTML = ic(icon) + '<span>' + esc(label) + '</span>' + (sub ? '' : navBadge(tab));
      item.onclick = () => {
        dialog.close();
        if (sub) goSub(tab, sub);
        else navGo(tab);
      };
      results.append(item);
    }
    if (!results.childElementCount) results.innerHTML = '<p class="hint" style="grid-column:1/-1;margin:8px 0">搵唔到相關功能，試下其他關鍵字。</p>';
    results.scrollTop = 0;
  }

  dialog.querySelector('button').onclick = () => dialog.close();
  dialog.onclose = () => dialog.remove();
  input.oninput = draw;
  input.onkeydown = e => {
    if (e.isComposing) return;
    if (e.key === 'Enter') { e.preventDefault(); results.firstElementChild?.click(); }
    if (e.key === 'ArrowDown') { e.preventDefault(); results.firstElementChild?.focus(); }
  };
  document.body.append(dialog);
  draw();
  dialog.showModal();
}

document.addEventListener('keydown', e => {
  if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 'k' || e.isComposing ||
      !$('snav') || S.navOpen || document.querySelector('dialog[open]')) return;
  e.preventDefault();
  adminFinder();
});

function listSearch(label) {
  return '<div class="admin-list-search"><input type="search" aria-label="' + label + '" placeholder="' + label
    + '" oninput="filterAdminList(this)"><small role="status"></small></div>';
}

function filterAdminList(input) {
  const term = input.value.trim().toLowerCase();
  const items = $('main').querySelectorAll('[data-search-row]');
  let count = 0;
  for (const item of items) {
    const matches = !term || item.textContent.toLowerCase().includes(term);
    item.hidden = !matches;
    if (matches) count++;
  }
  input.nextElementSibling.textContent = '符合 ' + count + ' / ' + items.length + ' 項 · 最多載入 300 筆';
  S.listQueries ??= {};
  S.listQueries[S.tab] = input.value;
}

function restoreListSearch() {
  const input = $('main').querySelector('.admin-list-search input');
  if (!input) return;
  input.value = S.listQueries?.[S.tab] || '';
  filterAdminList(input);
}
