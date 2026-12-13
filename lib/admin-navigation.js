/* Links between related admin pages use the same tab registry and permissions as the sidebar. */
const adminWorkflows = [
  ['review','reports','feedback','community','stories'],
  ['users','photos','catches','trips','names'],
  ['usage','insights','promo','lbpromo'],
  ['monitor','audit','todo','tester','cleanup']
];
function workflowLinks() {
  const group = adminWorkflows.find(keys => keys.includes(S.tab));
  if (!group) return '';
  const links = group.map(key => TABS.find(t => t[0] === key)).filter(Boolean);
  return '<nav class="admin-related" aria-label="相關功能">'+links.map(([key,label]) =>
    '<button type="button" class="chip" data-page="'+key+'" aria-pressed="'+(key===S.tab)+'" '+
    (key===S.tab ? 'disabled' : 'onclick="navGo(this.dataset.page)"')+'>'+label+navBadge(key)+'</button>'
  ).join('')+'</nav>';
}
function adminFinder() {
  const dialog = document.createElement('dialog');
  dialog.className = 'admin-finder';
  dialog.setAttribute('aria-labelledby','finder-heading');
  dialog.innerHTML = '<div class="in"><div class="top"><h3 id="finder-heading">快速前往</h3><span class="sp"></span>'+
    '<button type="button" class="btn icon" aria-label="關閉搜尋">'+ic('x')+'</button></div>'+
    '<input type="search" aria-label="搜尋功能" placeholder="搜尋功能，例如留言、會員、磅相" autofocus>'+
    '<div class="finder-results"></div></div>';
  const input = dialog.querySelector('input');
  const results = dialog.querySelector('.finder-results');
  const synonyms = {
    review:'磅相 批准 重量 品種 審批', reports:'舉報 投訴 排行榜',
    community:'釣港圈 留言 點讚 帖文 社群檢舉', feedback:'回饋 問題 建議',
    users:'會員 帳戶 管理員 停用', usage:'上線 活躍 統計', photos:'圖片 照片',
    catches:'釣獲 記錄', overview:'首頁 下載 在線', audit:'日誌 紀錄'
  };
  function draw() {
    const term = input.value.trim().toLowerCase();
    results.replaceChildren();
    for (const [key,label,icon] of TABS) {
      if (!(label+' '+key+' '+(synonyms[key]||'')).toLowerCase().includes(term)) continue;
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'btn';
      item.innerHTML = ic(icon)+esc(label)+navBadge(key);
      item.onclick = () => {dialog.close(); if (key !== S.tab || S.detail) navGo(key);};
      results.append(item);
    }
    if (!results.childElementCount) results.textContent = '搵唔到相關功能，試下其他關鍵字。';
    results.scrollTop = 0;
  }
  dialog.querySelector('button').onclick = () => dialog.close();
  dialog.onclose = () => dialog.remove();
  input.oninput = draw;
  input.onkeydown = e => {
    if (e.isComposing) return;
    if (e.key === 'Enter') {e.preventDefault(); results.firstElementChild?.click();}
    if (e.key === 'ArrowDown') {e.preventDefault(); results.firstElementChild?.focus();}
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
  return '<div class="admin-list-search"><input type="search" aria-label="'+label+'" placeholder="'+label+
    '" oninput="filterAdminList(this)"><small role="status"></small></div>';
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
  input.nextElementSibling.textContent = '符合 '+count+' / '+items.length+' 項 · 最多載入 300 筆';
  S.listQueries ??= {};
  S.listQueries[S.tab] = input.value;
}
function restoreListSearch() {
  const input = $('main').querySelector('.admin-list-search input');
  if (!input) return;
  input.value = S.listQueries?.[S.tab] || '';
  filterAdminList(input);
}
function reviewJumpLinks() {
  const bar = $('review-jumps');
  if (!bar) return;
  const targets = [['lbp-card','重量王者',S.lbp],['spp-card','品種王者',S.spp],
    ['bulk-card','大量魚獲',S.queue],['review-history','審核紀錄',S.done]];
  bar.innerHTML = targets.filter(([id]) => $(id)).map(([id,label,items]) =>
    '<button type="button" class="chip" data-target="'+id+'" onclick="jumpReview(this.dataset.target)">'+
      label+' '+items.length+'</button>').join('');
}
function jumpReview(id) {
  const section = $(id);
  if (!section) return;
  section.tabIndex = -1;
  section.focus({preventScroll:true});
  section.scrollIntoView({block:'start'});
}
