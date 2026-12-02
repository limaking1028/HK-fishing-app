/* iOS isolated-test community client. All authorization lives in the RPCs. */
(function (root) {
  'use strict';
  const MAX_PNG = 1024 * 1024;
  const UUID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
  const B64 = /^[A-Za-z0-9+/]+={0,2}$/;
  const PNG = [137, 80, 78, 71, 13, 10, 26, 10];
  function stripPng(input) {
    const bad = () => { throw new Error('魚相 PNG 無法處理'); };
    if (!PNG.every((b, i) => input[i] === b)) bad();
    const data = new DataView(input.buffer, input.byteOffset, input.byteLength);
    const parts = [input.subarray(0, 8)];
    let idat = false, ended = false, bytes = 8;
    for (let i = 8; i + 12 <= input.length;) {
      const n = data.getUint32(i), next = i + n + 12;
      if (next > input.length) bad();
      const chunk = String.fromCharCode(...input.subarray(i + 4, i + 8));
      if (i === 8 ? chunk !== 'IHDR' || n !== 13 : chunk === 'IHDR') bad();
      if (chunk === 'IHDR') {
        const w = data.getUint32(i + 8), h = data.getUint32(i + 12);
        if (!w || !h || Math.max(w, h) > 640) bad();
      }
      if (chunk === 'IDAT') idat = true;
      if (chunk === 'IEND') {
        if (!idat || n || next !== input.length) bad();
        ended = true;
      }
      if (['IHDR','IDAT','IEND'].includes(chunk)) {
        parts.push(input.subarray(i, next)); bytes += next - i;
      } else if (!/^[a-z][A-Za-z]{3}$/.test(chunk)) bad();
      i = next;
    }
    if (!ended || bytes > MAX_PNG) bad();
    const result = new Uint8Array(bytes);
    let offset = 0;
    for (const part of parts) { result.set(part, offset); offset += part.length; }
    return result;
  }
  function encode(bytes) {
    let binary = '';
    for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return btoa(binary);
  }
  async function cleanPhoto(raw, projectOrigin) {
    const fail = () => new Error('未能安全處理魚相，未有發帖');
    const url = new URL(raw);
    if (url.origin !== projectOrigin || url.username || url.password || url.search || url.hash ||
        !url.pathname.startsWith('/storage/v1/object/public/catch-photos/')) throw fail();
    const res = await fetch(url, { credentials:'omit', redirect:'error', cache:'no-store', signal:AbortSignal.timeout(15000) });
    if (!res.ok || !/^image\/(jpeg|png|webp)(?:;|$)/i.test(res.headers.get('Content-Type') || '')) throw fail();
    const blob = await res.blob();
    if (!blob.size || blob.size > 8 * 1024 * 1024) throw fail();
    const local = URL.createObjectURL(blob);
    try {
      const img = await new Promise((resolve, reject) => {
        const image = new Image();
        const timer = setTimeout(() => reject(fail()), 7000);
        image.onload = () => { clearTimeout(timer); resolve(image); };
        image.onerror = () => { clearTimeout(timer); reject(fail()); };
        image.src = local;
      });
      const scale = Math.min(1, 480 / Math.max(img.naturalWidth, img.naturalHeight));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
      const ctx = canvas.getContext('2d', {alpha:false});
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const encoded = atob(canvas.toDataURL('image/png').split(',')[1]);
      return encode(stripPng(Uint8Array.from(encoded, c => c.charCodeAt(0))));
    } finally { URL.revokeObjectURL(local); }
  }
  function captionValue(raw) {
    const caption = raw.trim();
    if ([...caption].length > 140 || /[\r\n]/.test(caption)) throw new Error('心得最多 140 字，不可換行');
    if (/https?:|www\.|[-+]?\d{1,3}\.\d+\s*[,，/ ]\s*[-+]?\d{1,3}\.\d+/i.test(caption)) throw new Error('心得唔可以包含網址或座標');
    return caption;
  }
  function createClient(sb, prepare) {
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
        const row = await call('preview', {p_catch:id});
        let photo;
        try { photo = await prepare(row.photo_url); }
        catch (_) { throw new Error('未能安全處理魚相，未有發帖'); }
        if (typeof photo !== 'string' || photo.length > 1398104 || !B64.test(photo)) {
          throw new Error('未能安全處理魚相，未有發帖');
        }
        return {id, species:row.species, weight:row.weight, photoUrl:row.photo_url, photo};
      },
      publish: (draft, raw) => call('publish', {p_catch:draft.id, p_species:draft.species,
        p_weight:draft.weight, p_source:draft.photoUrl, p_png:draft.photo, p_caption:captionValue(raw)}),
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
      const client=createClient(db, url=>cleanPhoto(url, root.HKF.manifest.url));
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
  const api={stripPng,createClient,mount};
  if (typeof module==='object' && module.exports) module.exports=api;
  else root.HKFCommunity=api;
})(globalThis);
