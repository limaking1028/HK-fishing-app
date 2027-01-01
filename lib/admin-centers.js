const centerText = {
  pending:'待審', approved:'已批准', rejected:'已拒絕', open:'待處理', resolved:'已處理',
  dismissed:'已駁回', new:'未處理', done:'已處理', published:'已發布', draft:'草稿',
  spam:'垃圾訊息', offensive:'不當內容', fake:'虛假記錄', photo:'相片問題', name:'名稱問題',
  bug:'問題回報', idea:'功能建議', other:'其他', interest:'興趣登記'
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

function userCenterMarkup() {
  return '<section id="user-center-more" class="card center-queue"><h2>社群、檢舉及內部備註</h2>'
    +'<p role="status" class="hint">載入中…</p></section>';
}

async function loadUserCenter(slot, user) {
  try {
    const info = await rpc('admin_center_user',{p_user:user});
    if (!slot.isConnected || S.detail!==user) return;
    slot.innerHTML = '<h2>社群、檢舉及內部備註</h2><p class="hint">保留期內共使用 '+esc(info.usage_minutes)+' 分鐘 · 最後使用回報 '+esc(fmt(info.last_usage_at))+'</p>'
      +'<div class="center-controls">'+centerBtn('查全部時間榜單','loadCenterRank(this)')
      +'<span aria-live="polite" class="hint" style="margin:0"></span></div><div class="center-panels">'
      +'<section><h3>公開帖文（最近 20 篇）</h3>'
      +centerList(info.posts, p=>'<li><span>'+esc(p.caption||p.species||'動態')+'<small>'+esc(fmt(p.created_at))+'</small></span></li>')
      +'</section><section><h3>公開留言（最近 20 則）</h3>'
      +centerList(info.comments,p=>'<li><span>'+esc(p.body)+'<small>'+esc(fmt(p.created_at))+'</small></span></li>')
      +'</section><section><h3>被檢舉紀錄（最近 20 筆）</h3>'
      +centerList(info.reports,p=>'<li><span>'+esc(centerText[p.reason]||p.reason)+'<small>'
        +(p.source==='community'?'釣港圈':'排行榜及用戶')+' · '+esc(centerText[p.status]||p.status)+' · '+esc(fmt(p.created_at))
        +'</small></span></li>')
      +'</section><section><h3>釣港圈禁言</h3>'
      +'<p class="hint">'+(info.mute_until?'禁言至 '+esc(fmt(info.mute_until)):'目前未禁言')+'</p>'
      +'<form class="center-controls" onsubmit="saveUserCenter(event,this,\'mute\')"><label>期限 <select name="value"><option value="1">1 小時</option>'
      +'<option value="24">1 日</option><option value="168">7 日</option><option value="720">30 日</option>'
      +(info.mute_until?'<option value="0">解除禁言</option>':'')
      +'</select></label> <button class="btn sm" type="submit">套用</button></form></section></div>'
      +'<section style="margin-top:16px"><h3>管理員備註（最近 30 則）</h3>'
      +centerList(info.notes,n=>'<li><span class="center-copy">'+esc(n.body)+'<small>'+esc(n.author)+' · '+esc(fmt(n.created_at))+'</small></span></li>')
      +'<form onsubmit="saveUserCenter(event,this,\'note\')" style="margin-top:10px;display:grid;gap:8px"><label class="f">新增內部備註<textarea name="value" maxlength="1000" rows="3" required style="margin-top:6px"></textarea></label>'
      +'<div><button type="submit" class="btn sm pri">儲存備註</button> <small role="status"></small></div></form></section>';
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
    slot.textContent = '數量榜 '+(rank.quantity?'第 '+rank.quantity.pos+' 名 · '+rank.quantity.catch_count+' 條':'未上榜')
      +' ｜ 品種榜 '+(rank.species?'第 '+rank.species+' 名 · '+(rank.quantity?.species_count ?? '—')+' 種':'未上榜')
      +(rank.quantity?.biggest_kg?' ｜ 計榜魚獲最重 '+catchWeightLabel(rank.quantity.biggest_kg):'');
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

async function attachCommunityPostHighlights(root) {
  try {
    const data = await rpc('admin_center_community_stats');
    if (!root?.isConnected) return;
    const highlights = data?.highlights || {};
    for (const card of root.querySelectorAll('#center-community-posts [data-center-id]')) {
      const actions = card.querySelector('.row');
      if (!actions || card.hasAttribute('data-center-deleted')) continue;
      card.querySelector('[data-post-highlight]')?.remove();
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'btn sm';
      button.dataset.postHighlight = '';
      const kind = highlights[card.dataset.centerId];
      button.textContent = kind==='pinned'?'已置頂 · 更改':kind==='featured'?'已精選 · 更改':'精選或置頂';
      button.onclick = () => editCenterHighlight(button, card.dataset.centerId, kind);
      actions.append(button);
    }
  } catch (_) {}
}

async function loadCommunityCenter(slot) {
  slot.innerHTML = '<h2>近 7 日社群營運與設定</h2><p role="status" class="hint">載入中…</p>';
  try {
    const data = await rpc('admin_center_community_stats');
    if (!slot.isConnected) return;
    slot.innerHTML = '<h2>近 7 日社群營運</h2><p class="hint">舊讚好冇時間記錄；取消讚好會從統計扣除。</p>'
      +'<div class="tw" style="box-shadow:none;border:1px solid var(--bd)"><table class="t"><thead><tr><th>香港日期</th><th>公開帖文</th><th>留言</th><th>仍有效嘅新讚好</th></tr></thead><tbody>'
      +data.daily.map(d=>'<tr><td class="first">'+esc(d.day)+'</td><td data-l="公開帖文">'+esc(d.posts)+'</td><td data-l="留言">'+esc(d.comments)
        +'</td><td data-l="仍有效嘅新讚好">'+esc(d.likes)+'</td></tr>').join('')+'</tbody></table></div>'
      +'<div class="center-panels"><section><h3>近 7 日熱門帖文</h3>'
      +centerList(data.popular,p=>'<li><span>'+esc(p.label)+'<small>'+esc(p.interactions)+' 次讚好及留言</small></span>'
        +'<button class="btn sm" type="button" data-post="'+esc(p.id)+'" data-highlight="'+esc(data.highlights[p.id]||'')+'" onclick="editCenterHighlight(this,this.dataset.post,this.dataset.highlight)">精選或置頂</button></li>')
      +'</section><section><h3>近 7 日活躍釣友</h3>'
      +centerList(data.active,a=>'<li><span>'+esc(a.name)+'<small>'+esc(a.contributions)+' 篇帖文及留言</small></span>'
        +'<button class="btn sm" type="button" data-user="'+esc(a.user_id)+'" onclick="openUser(this.dataset.user)">查看用戶</button></li>')
      +'</section></div><div class="center-panels"><section><h3>釣港圈官方公告</h3>'
      +'<form onsubmit="saveCommunityCenter(event,this,\'announcement\')" style="display:grid;gap:8px">'
      +'<label class="f">公告內容<textarea name="value" rows="3" maxlength="500" style="margin-top:6px">'+esc(data.announcement||'')+'</textarea></label>'
      +'<p class="hint" style="margin:0">只顯示於釣港圈分頁（全 App 頂部橫幅請於「系統與提醒」設定）。清空儲存即可下架。</p>'
      +'<div><button class="btn pri sm" type="submit">更新公告</button></div></form>'
      +'</section><section><h3>自訂違規關鍵字</h3>'
      +centerList(data.keywords,k=>'<li><span class="center-copy">'+esc(k)+'</span><button type="button" class="btn sm" data-word="'+esc(k)
        +'" onclick="removeCenterKeyword(this)">移除</button></li>')
      +'<form onsubmit="saveCommunityCenter(event,this,\'keyword_add\')" style="margin-top:10px;display:grid;gap:8px"><label class="f">新增關鍵字<input name="value" type="text" minlength="2" maxlength="60" required style="margin-top:6px"></label>'
      +'<p class="hint" style="margin:0">新公開帖文、標籤同留言包含字詞就會被拒絕（英文唔分大小寫）。</p>'
      +'<div><button type="submit" class="btn sm">新增字詞</button></div></form></section></div>';
  } catch (error) {
    if (slot.isConnected) centerFailure(slot,error,"loadCommunityCenter($('center-community-ops'))");
  }
}

async function saveCommunityCenter(event,form,action) {
  event.preventDefault();
  const value=form.elements.value.value.trim();
  if (action==='announcement' && !await ask({title:value?'更新釣港圈公告？':'下架釣港圈公告？',body:'變更會顯示於釣港圈。'})) return;
  if (!form.isConnected) return;
  await mutateCenterCommunity(event.submitter||form.querySelector('button'),action,value,null);
}

async function removeCenterKeyword(button) {
  if (await ask({title:'移除關鍵字？',body:button.dataset.word}) && button.isConnected) {
    await mutateCenterCommunity(button,'keyword_remove',button.dataset.word,null);
  }
}

function editCenterHighlight(button,postId,kind) {
  const dialog=document.createElement('dialog');
  dialog.innerHTML='<form class="in"><h3>設定帖文推薦</h3><label class="f">顯示方式 <select name="kind" style="margin-top:6px">'
    +'<option value="pinned">置頂</option><option value="featured">精選</option><option value="">取消推薦</option>'
    +'</select></label><p style="margin-top:8px">會先顯示置頂，再顯示精選，合共最多 3 篇。</p>'
    +'<div class="row"><button type="button" class="btn">取消</button><button type="submit" class="btn pri">儲存</button></div></form>';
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
  const postsRoot=$('center-community-posts');
  try {
    await rpc('admin_center_community_set',{p_action:action,p_text:text,p_id:id});
    toast('已儲存');
    if (slot?.isConnected) await loadCommunityCenter(slot);
    if (postsRoot?.isConnected) await attachCommunityPostHighlights($('main'));
  } catch(error) {toast(error.message);}
  finally {button.disabled=false;}
}
