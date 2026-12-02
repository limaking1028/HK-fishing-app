/* iOS isolated-test community client. The Edge Function owns photo derivation. */
(function (root) {
  'use strict';
  const UUID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
  const B64 = /^[A-Za-z0-9+/]+={0,2}$/;
  function captionValue(raw) {
    const caption = raw.trim();
    if ([...caption].length > 140 || /[\r\n]/.test(caption)) throw new Error('心得最多 140 字，不可換行');
    if (/https?:|www\.|[-+]?\d{1,3}\.\d+\s*[,，/ ]\s*[-+]?\d{1,3}\.\d+/i.test(caption)) throw new Error('心得唔可以包含網址或座標');
    return caption;
  }
  function createClient(sb) {
    async function photoCall(body) {
      const errors = {auth:'請重新登入測試帳號',not_owned:'只可以分享自己已同步、有魚相嘅魚獲',
        source_changed:'魚獲或魚相有更新，請關閉後重新預覽',already_posted:'呢條魚獲已發佈或已被下架',
        photo_decode:'魚相讀唔到，未有發帖',photo_source:'搵唔到可用嘅原相，未有發帖',
        photo_size:'魚相太大，未有發帖',content_invalid:'魚相或心得格式不符，未有發帖'};
      const fallback='暫時未能使用釣友魚獲，請稍後再試';
      let response;
      try { response=await sb.functions.invoke('community-catch-photo',{body}); }
      catch (_) { throw new Error(fallback); }
      if (response.error) {
        const detail=await response.error.context?.json?.().catch(()=>null);
        throw new Error(Object.hasOwn(errors,detail?.error) ? errors[detail.error] : fallback);
      }
      return response.data;
    }
    async function call(name, args = {}) {
      const errors = { CM001:'只可以分享自己已同步、有魚相嘅魚獲', CM002:'魚獲有更新，請關閉後重新預覽',
        CM003:'呢條魚獲已發佈或已被下架', CM004:'呢個帖已不可見或冇權限', CM005:'魚相或心得格式不符，未有發帖' };
      let response;
      try { response = await sb.rpc('community_catch_' + name, args); }
      catch (_) { throw new Error('暫時未能使用釣友魚獲，請稍後再試'); }
      if (response.error) throw new Error(errors[response.error.code] || '暫時未能使用釣友魚獲，請稍後再試');
      return response.data;
    }
    return {
      async preview(id) {
        if (!UUID.test(id)) throw new Error('魚獲未同步，暫時唔可以分享');
        const row=await photoCall({action:'preview',catchId:id});
        if (typeof row?.photo!=='string' || row.photo.length>1398104 || !B64.test(row.photo) || !/^[0-9a-f]{64}$/.test(row.revision)) {
          throw new Error('未能安全處理魚相，未有發帖');
        }
        return {id,species:row.species,weight:row.weight,photo:row.photo,revision:row.revision};
      },
      async publish(draft,raw) {
        const post=await photoCall({action:'publish',catchId:draft.id,revision:draft.revision,caption:captionValue(raw)});
        if (!UUID.test(post?.id)) throw new Error('未能確認發帖結果，請重新開啟列表');
        return post.id;
      },
      list: before => call('list', {p_before:before}),
      detail: id => call('detail', {p_post:id}),
      act: (kind, id) => call(kind, {p_post:id})
    };
  }
  function mount({ getDb, getUser }) {
    const dialog = document.getElementById('hkf-community');
    if (!dialog) return;
    let generation = 0, revalidate;
    const el = (tag, text) => { const n = document.createElement(tag); if (text != null) n.textContent = text; return n; };
    const button = (label, fn) => { const n=el('button',label); n.type='button'; n.className='btn btn-outline'; n.onclick=fn; return n; };
    const invalidate = () => { generation++; revalidate=null; dialog.replaceChildren(); };
    dialog.addEventListener('close', () => { if (!dialog.open) invalidate(); });
    function frame(title, back) {
      invalidate();
      const h=el('h2',title); h.id='hkf-community-title'; h.tabIndex=-1;
      const body=el('section'), status=el('p'); status.setAttribute('role','status');
      const bar=el('div'); bar.className='hkf-community-actions';
      const close=button('關閉',()=>{ invalidate(); dialog.close(); });
      if (back) bar.append(button('返列表',back));
      bar.append(close); dialog.append(h,body,status,bar);
      if (!dialog.open) dialog.showModal();
      h.focus();
      return {body,status,bar,close};
    }
    function render(body, row) {
      if (typeof row.photo === 'string' && row.photo.length < 1400000 && B64.test(row.photo)) {
        const img = el('img'); img.src='data:image/png;base64,'+row.photo; img.alt=row.species+'魚相'; body.append(img);
      }
      body.append(el('p',row.species));
      if (row.weight != null) body.append(el('p',row.weight+' 公斤'));
      if (row.caption) body.append(el('p',row.caption));
    }
    async function open(title, operation, back) {
      const view=frame(title,back), user=getUser(), ticket=generation;
      const current=()=>dialog.open && ticket===generation && getUser()===user;
      const db=getDb();
      if (!db || !user) { view.status.textContent='請登入測試帳號'; return; }
      const client=createClient(db);
      view.status.textContent='載入中…';
      try { await operation(client,view,current); }
      catch (error) { if (current()) view.status.textContent=error.message; }
    }
    function feed(before=null) {
      return open('釣友魚獲',async (client,{body,status,bar,close},current)=>{
        revalidate=()=>feed(before);
        const rows=await client.list(before);
        if (!current()) return;
        status.textContent=rows.length?'':'暫時未有釣友魚獲';
        for (const row of rows) {
          const item=el('article'); render(item,row); item.append(button('睇原帖',()=>detail(row.id)));
          body.append(item);
        }
        if (before) bar.insertBefore(button('返最新',()=>feed()),close);
        if (rows.length===20) bar.insertBefore(button('較早魚獲',()=>feed(rows.at(-1).id)),close);
      });
    }
    function detail(id, notice='') {
      return open('魚獲原帖',async (client,{body,status,bar,close},current)=>{
        revalidate=()=>detail(id);
        const row=await client.detail(id);
        if (!current()) return;
        status.textContent=notice || (!row?'呢個帖已不可見':'');
        if (!row) return;
        render(body,row);
        if (row.reported_to_admin) body.append(el('p','管理員提示：收到舉報'));
        for (const [can,kind,label,done] of [[row.can_withdraw,'withdraw','撤回','已撤回'],[row.can_report,'report','舉報','已舉報'],[row.can_hide,'hide','管理員下架','已下架']]) {
          if (!can) continue;
          const action=button(label,async()=>{
            if (!current() || !root.confirm('確認'+label+'呢個魚獲帖？')) return;
            for (const b of bar.querySelectorAll('button')) if (b!==close) b.disabled=true;
            try { await client.act(kind,id); if (current()) detail(id,done); }
            catch(error) { if (current()) { status.textContent=error.message; for (const b of bar.querySelectorAll('button')) b.disabled=false; } }
          });
          bar.insertBefore(action,close);
        }
      },()=>feed());
    }
    function preview(id) {
      return open('分享到釣港・預覽',async (client,{body,status,bar,close},current)=>{
        const draft=await client.preview(id);
        if (!current()) return;
        status.textContent=''; render(body,draft);
        const label=el('label','一句心得（選填）'); const input=el('input'); input.type='text'; input.maxLength=140;
        label.append(input); body.append(label,el('p','確認後先會公開。請勿寫釣點、座標或私人資料，亦唔好用可辨認釣點嘅相片。'));
        const publish=button('確認發帖',async()=>{
          if (!current()) return;
          publish.disabled=true; input.disabled=true;
          try { const post=await client.publish(draft,input.value); if (current()) detail(post,'已發佈到釣友魚獲'); }
          catch (error) { if (current()) { status.textContent=error.message; publish.disabled=false; input.disabled=false; } }
        });
        bar.insertBefore(publish,close);
      });
    }
    document.getElementById('view-my').addEventListener('click',e=>{
      const share=e.target.closest('[data-community-catch]');
      if (share) preview(share.dataset.communityCatch);
      else if (e.target.closest('[data-community-feed]')) feed();
    });
    document.addEventListener('visibilitychange',()=>{ if (!document.hidden && dialog.open && revalidate) revalidate(); });
    root.addEventListener('pagehide',()=>{invalidate(); if (dialog.open) dialog.close();});
  }
  const api={createClient,mount};
  if (typeof module==='object' && module.exports) module.exports=api;
  else root.HKFCommunity=api;
})(globalThis);
