const centerText = {
  pending:'待審', approved:'已批准', rejected:'已拒絕', open:'待處理', resolved:'已處理',
  dismissed:'已駁回', new:'未處理', done:'已處理', published:'已發布', draft:'草稿',
  spam:'垃圾訊息', offensive:'不當內容', fake:'虛假記錄', photo:'相片問題', name:'名稱問題',
  bug:'問題回報', idea:'功能建議', other:'其他', interest:'興趣登記'
};
const centerQueues = {
  weight:['重量王者','review','lbp-card'],
  species:['品種王者','review','spp-card'],
  bulk:['大量魚獲','review','bulk-card'],
  community:['釣港圈檢舉','community','center-community-reports'],
  reports:['排行榜及用戶檢舉','reports'],
  feedback:['意見箱','feedback'],
  stories:['釣友故事','stories']
};
const centerBtn = (text, action) => '<button type="button" class="btn sm" onclick="'+action+'">'+text+'</button>';
const centerList = (rows, display) => rows.length
  ? '<ul class="center-list">'+rows.map(display).join('')+'</ul>' : '<p class="hint">暫無記錄。</p>';
function centerFailure(node, error, retry) {
  node.innerHTML = missingRPC(error) ? '<p class="hint">此環境尚未啟用新版管理資料。</p>'
    : '<p role="alert">暫時載入失敗。</p>'+centerBtn('重試',retry);
}
function centerFocus(node) {
  if (!node?.isConnected) return;
  node.tabIndex = -1;
  node.focus({preventScroll:true});
  node.scrollIntoView({block:'start'});
}
function centerSectionButtons(sections) {
  return '<nav class="center-controls" aria-label="頁內跳轉">'+sections.map(([id,label])=>
    '<button type="button" class="chip" data-section="'+id+'" onclick="centerFocus($(this.dataset.section))">'+label+'</button>'
  ).join('')+'</nav>';
}

function centerQueueMarkup() {
  return '<details class="card center-queue" id="center-queue"><summary>統一待辦及處理紀錄</summary>'+
    '<form class="center-controls" onchange="loadCenterQueue(this,0)" onsubmit="event.preventDefault()">'+
    '<label>狀態 <select name="state"><option value="open">待處理／草稿</option><option value="closed">已處理／已發布</option></select></label>'+
    '<label>類別 <select name="kind"><option value="all">全部</option>'+
      Object.entries(centerQueues).map(([id,[label]])=>'<option value="'+id+'">'+label+'</option>').join('')+
    '</select></label><label>排序 <select name="order"><option value="old">時間最早</option>'+
    '<option value="recent">時間最新</option></select></label></form><div data-queue-results aria-live="polite"></div></details>';
}
function activateCenterQueue() {
  const panel = $('center-queue');
  S.centerQueue ??= {kind:'all',state:'open',order:'old',offset:0};
  const form = panel.querySelector('form');
  for (const key of ['kind','state','order']) form.elements[key].value = S.centerQueue[key];
  panel.open = true;
  const initial = loadCenterQueue(form,S.centerQueue.offset);
  // The initial load is already in progress, even if its opening toggle fires later.
  let opened = false;
  panel.addEventListener('toggle', () => {
    if (panel.open && opened) loadCenterQueue(form,S.centerQueue.offset);
    opened = true;
  });
  return initial;
}
async function loadCenterQueue(form, offset) {
  const state = form.elements.state.value;
  const data = {kind:form.elements.kind.value,state,order:form.elements.order.value,offset};
  S.centerQueue = data;
  const box = form.nextElementSibling;
  box.textContent = '載入中…';
  try {
    const result = await rpc('admin_center_queue',{p_kind:data.kind,p_closed:state==='closed',p_oldest:data.order==='old',p_offset:offset});
    if (!box.isConnected || S.centerQueue !== data) return;
    box.innerHTML = '<p class="hint">共 '+esc(result.total)+' 項。魚獲待審以來源記錄時間排序。</p>'+
      centerList(result.items, item=>{
        const [label,tab] = centerQueues[item.kind];
        const available = TABS.some(t=>t[0]===tab) || item.kind==='stories';
        return '<li><span><b>'+esc(centerText[item.label]||item.label||label)+'</b><small>'+
          label+' · '+esc(centerText[item.status]||item.status)+' · '+esc(fmt(item.at))+'</small></span>'+
          (!available||(state==='closed'&&['weight','species','community'].includes(item.kind))?'':'<button class="btn sm" type="button" data-kind="'+item.kind+'" data-id="'+esc(item.id)+
          '" data-label="'+esc(item.label||'')+'" onclick="openCenterItem(this)">'+(state==='closed'?'查看':'前往')+'</button>')+'</li>';
      })+'<div class="center-controls">'+
      (offset>0?centerBtn('上一頁','loadCenterQueue(this.parentElement.parentElement.previousElementSibling,'+(offset-40)+')'):'')+
      (offset+40<result.total?centerBtn('下一頁','loadCenterQueue(this.parentElement.parentElement.previousElementSibling,'+(offset+40)+')'):'')+
      '</div>';
  } catch (error) {
    if (!box.isConnected || S.centerQueue!==data) return;
    centerFailure(box,error,'loadCenterQueue(this.parentElement.previousElementSibling,'+offset+')');
  }
}
async function openCenterItem(button) {
  const {kind,id,label} = button.dataset;
  const [,destination,section] = centerQueues[kind];
  const tab = kind==='stories'&&!TABS.some(t=>t[0]==='stories') ? 'community' : destination;
  const closed = S.centerQueue.state==='closed';
  if (tab==='reports') S.rpFilter = closed?'all':'open';
  if (tab==='feedback') {S.fbFilter=closed?'done':'new';S.fbCat='all';}
  if (tab==='reports' || tab==='feedback') {S.listQueries ??= {}; S.listQueries[tab]='';}
  if (tab==='review') S.reviewSection=closed?'review-history':section;
  await go(tab);
  if (S.tab!==tab) return;
  const rows = Array.from($('main').querySelectorAll('[data-center-id]'));
  const match = rows.find(row=>row.dataset.centerId===id && (kind!=='bulk'||row.dataset.centerLabel===label));
  centerFocus(match || (section && $(section)));
  if (!match && (tab==='reports'||tab==='feedback'||tab==='community')) toast('清單只顯示目前已載入嘅項目。');
}

function userCenterMarkup() {
  return '<section id="user-center-more" class="card center-queue"><h2>社群、檢舉及內部備註</h2>'+
    '<p role="status">載入中…</p></section>';
}
async function loadUserCenter(slot, user) {
  try {
    const info = await rpc('admin_center_user',{p_user:user});
    if (!slot.isConnected || S.detail!==user) return;
    slot.innerHTML = '<h2>社群、檢舉及內部備註</h2><p>保留期內共使用 '+esc(info.usage_minutes)+' 分鐘 · 最後使用回報 '+esc(fmt(info.last_usage_at))+'</p>'+
      '<div class="center-controls">'+centerBtn('查全部時間榜單','loadCenterRank(this)')+
      '<span aria-live="polite"></span></div><div class="center-panels">'+
      '<section><h3>公開帖文（最近 20 篇）</h3>'+
      centerList(info.posts, p=>'<li><span>'+esc(p.caption||p.species||'動態')+'<small>'+esc(fmt(p.created_at))+'</small></span></li>')+
      '</section><section><h3>公開留言（最近 20 則）</h3>'+
      centerList(info.comments,p=>'<li><span>'+esc(p.body)+'<small>'+esc(fmt(p.created_at))+'</small></span></li>')+
      '</section><section><h3>被檢舉紀錄（最近 20 筆）</h3>'+
      centerList(info.reports,p=>'<li><span>'+esc(centerText[p.reason]||p.reason)+'<small>'+
        (p.source==='community'?'釣港圈':'排行榜及用戶')+' · '+esc(centerText[p.status]||p.status)+' · '+esc(fmt(p.created_at))+
        '</small></span></li>')+
      '</section><section><h3>釣港圈禁言</h3>'+
      '<p>'+(info.mute_until?'禁言至 '+esc(fmt(info.mute_until)):'目前未禁言')+'</p>'+
      '<form onsubmit="saveUserCenter(event,this,\'mute\')"><label>期限 <select name="value"><option value="1">1 小時</option>'+
      '<option value="24">1 日</option><option value="168">7 日</option><option value="720">30 日</option>'+
      (info.mute_until?'<option value="0">解除禁言</option>':'')+
      '</select></label> <button class="btn sm" type="submit">套用</button></form></section></div>'+
      '<section><h3>管理員備註（最近 30 則）</h3>'+
      centerList(info.notes,n=>'<li><span class="center-copy">'+esc(n.body)+'<small>'+esc(n.author)+' · '+esc(fmt(n.created_at))+'</small></span></li>')+
      '<form onsubmit="saveUserCenter(event,this,\'note\')"><label>新增內部備註<textarea name="value" maxlength="1000" rows="3" required></textarea></label>'+
      '<button type="submit" class="btn sm pri">儲存備註</button><small role="status"></small></form></section>';
  } catch (error) {
    if (slot.isConnected) centerFailure(slot,error,"loadUserCenter($('user-center-more'),S.detail)");
  }
}
async function loadCenterRank(button) {
  const slot = button.nextElementSibling;
  button.disabled = true;
  slot.textContent = '載入中…';
  try {
    const rank = await rpc('admin_center_user_rank',{p_user:S.detail});
    slot.textContent = '數量榜 '+(rank.quantity?'第 '+rank.quantity.pos+' 名 · '+rank.quantity.catch_count+' 條':'未上榜')+
      ' ｜ 品種榜 '+(rank.species?'第 '+rank.species+' 名 · '+(rank.quantity?.species_count ?? '—')+' 種':'未上榜')+
      (rank.quantity?.biggest_kg?' ｜ 計榜魚獲最重 '+catchWeightLabel(rank.quantity.biggest_kg):'');
  } catch (_) {slot.textContent='暫未能載入榜單。';}
  finally {button.disabled=false;}
}
async function saveUserCenter(event, form, action) {
  event.preventDefault();
  const button = event.submitter || form.querySelector('button');
  const user = S.detail;
  const value = form.elements.value.value.trim();
  const slot = $('user-center-more');
  if (!value) return;
  button.disabled=true;
  try {
    if (action==='mute' && !await ask({title:value==='0'?'解除釣港圈禁言？':'設定釣港圈禁言？',body:'適用於公開帖文同留言。',danger:value!=='0'})) return;
    if (!slot.isConnected || S.detail!==user) return;
    await (action==='mute'?rpc('admin_center_mute',{p_user:user,p_hours:Number(value)}):
      rpc('admin_center_user_note',{p_user:user,p_body:value}));
    toast('已儲存');
    if (slot.isConnected) await loadUserCenter(slot,user);
  } catch (error) {toast(error.message);}
  finally {button.disabled=false;}
}

function centerCommunityOptions(main, active) {
  return {db:sb,main,header:header('釣港圈營運中心'),active,ask,toast,onRender: root=>{
    if (!active()) return;
    const slot=document.createElement('section');
    slot.className='card center-queue';
    slot.id='center-community-ops';
    const reports=root.querySelector('#center-community-reports');
    if (!reports) return;
    reports.insertAdjacentHTML('beforebegin',centerSectionButtons([
      ['center-community-ops','營運數據與設定'],['center-community-reports','待處理檢舉'],
      ['center-community-posts','動態及留言'],['center-community-stories','釣友故事']
    ]));
    reports.before(slot);
    return loadCommunityCenter(slot);
  }};
}
async function loadCommunityCenter(slot) {
  slot.innerHTML='<h2>近 7 日社群營運</h2><p role="status">載入中…</p>';
  try {
    const data=await rpc('admin_center_community_stats');
    if (!slot.isConnected) return;
    slot.innerHTML='<h2>近 7 日社群營運</h2>'+
      '<div class="tw"><table class="t"><thead><tr><th>香港日期</th><th>公開帖文</th><th>留言</th><th>仍有效嘅新讚好</th></tr></thead><tbody>'+
      data.daily.map(d=>'<tr><td class="first">'+esc(d.day)+'</td><td data-l="公開帖文">'+esc(d.posts)+'</td><td data-l="留言">'+esc(d.comments)+
        '</td><td data-l="仍有效嘅新讚好">'+esc(d.likes)+'</td></tr>').join('')+'</tbody></table></div>'+
      '<p class="hint">舊讚好冇時間記錄。取消讚好會從統計扣除。</p>'+
      '<div class="center-panels"><section><h3>近 7 日刊登嘅熱門帖文</h3>'+
      centerList(data.popular,p=>'<li><span>'+esc(p.label)+'<small>'+esc(p.interactions)+' 次讚好及留言</small></span>'+
        '<button class="btn sm" type="button" data-post="'+esc(p.id)+'" data-highlight="'+esc(data.highlights[p.id]||'')+'" onclick="centerHighlightFromList(this)">精選或置頂</button></li>')+
      '</section><section><h3>近 7 日活躍釣友</h3>'+
      centerList(data.active,a=>'<li><span>'+esc(a.name)+'<small>'+esc(a.contributions)+' 篇帖文及留言</small></span>'+
        '<button class="btn sm" type="button" data-user="'+esc(a.user_id)+'" onclick="openUser(this.dataset.user)">查看用戶</button></li>')+
      '</section></div><div class="center-panels"><section><h3>官方公告</h3>'+
      '<form onsubmit="saveCommunityCenter(event,this,\'announcement\')">'+
      '<label>公告內容<textarea name="value" rows="3" maxlength="500">'+esc(data.announcement||'')+'</textarea></label>'+
      '<p class="hint">顯示於網頁版釣港圈。清空再儲存可下架。</p><button class="btn pri sm" type="submit">更新公告</button></form>'+
      '</section><section><h3>自訂違規關鍵字</h3>'+
      centerList(data.keywords,k=>'<li><span class="center-copy">'+esc(k)+'</span><button type="button" class="btn sm" data-word="'+esc(k)+
        '" onclick="removeCenterKeyword(this)">移除</button></li>')+
      '<form onsubmit="saveCommunityCenter(event,this,\'keyword_add\')"><label>新增關鍵字<input name="value" minlength="2" maxlength="60" required></label>'+
      '<p class="hint">新公開帖文、標籤同留言包含字詞就會被拒絕。英文唔分大小寫。</p>'+
      '<button type="submit" class="btn sm">新增字詞</button></form></section></div>';
    for (const card of $('main').querySelectorAll('#center-community-posts [data-center-id]')) {
      const actions=card.querySelector('.row');
      if (!actions || card.hasAttribute('data-center-deleted')) continue;
      card.querySelector('[data-post-highlight]')?.remove();
      const button=document.createElement('button');
      button.type='button';
      button.className='btn sm';
      button.dataset.postHighlight='';
      const kind=data.highlights[card.dataset.centerId];
      button.textContent=kind==='pinned'?'已置頂 · 更改':kind==='featured'?'已精選 · 更改':'精選或置頂';
      button.onclick=()=>editCenterHighlight(button,card.dataset.centerId,kind);
      actions.append(button);
    }
  } catch (error) {
    if (slot.isConnected) centerFailure(slot,error,"loadCommunityCenter($('center-community-ops'))");
  }
}
async function saveCommunityCenter(event,form,action) {
  event.preventDefault();
  const value=form.elements.value.value.trim();
  if (action==='announcement' && !await ask({title:value?'更新官方公告？':'下架官方公告？',body:'變更會顯示於網頁版釣港圈。'})) return;
  if (!form.isConnected) return;
  await mutateCenterCommunity(event.submitter||form.querySelector('button'),action,value,null);
}
async function removeCenterKeyword(button) {
  if (await ask({title:'移除關鍵字？',body:button.dataset.word}) && button.isConnected) {
    await mutateCenterCommunity(button,'keyword_remove',button.dataset.word,null);
  }
}
function centerHighlightFromList(button) {
  const postId=button.dataset.post;
  const card=Array.from($('main').querySelectorAll('#center-community-posts [data-center-id]'))
    .find(node=>node.dataset.centerId===postId);
  const control=card?.querySelector('[data-post-highlight]');
  if (control) {centerFocus(card); control.click();}
  else editCenterHighlight(button,postId,button.dataset.highlight);
}
function editCenterHighlight(button,postId,kind) {
  const dialog=document.createElement('dialog');
  dialog.innerHTML='<form class="in"><h3>設定帖文推薦</h3><label>顯示方式 <select name="kind">'+
    '<option value="pinned">置頂</option><option value="featured">精選</option><option value="">取消推薦</option>'+
    '</select></label><p>網頁版會先顯示置頂，再顯示精選，合共最多 3 篇。</p>'+
    '<div class="row"><button type="button" class="btn">取消</button><button type="submit" class="btn pri">儲存</button></div></form>';
  const form=dialog.querySelector('form');
  form.elements.kind.value=kind||'pinned';
  dialog.querySelector('[type=button]').onclick=()=>dialog.close();
  dialog.onclose=()=>dialog.remove();
  form.onsubmit=async event=>{
    event.preventDefault();
    const value=form.elements.kind.value;
    dialog.close();
    if(button.isConnected) await mutateCenterCommunity(button,'highlight',value,postId);
  };
  document.body.append(dialog);
  dialog.showModal();
}
async function mutateCenterCommunity(button,action,text,id) {
  button.disabled=true;
  const slot=$('center-community-ops');
  try {
    await rpc('admin_center_community_set',{p_action:action,p_text:text,p_id:id});
    toast('已儲存');
    if(slot?.isConnected) await loadCommunityCenter(slot);
  } catch(error) {toast(error.message);}
  finally {button.disabled=false;}
}
