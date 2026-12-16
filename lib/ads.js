(() => {
  'use strict';

  const CACHE_TTL_MS = 5 * 60 * 1000;
  let cache = null;
  let cacheAt = 0;

  function esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, ch => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[ch]);
  }

  function safeHttps(url) {
    if (!/^https:\/\/[^/\s?#]+[^\s]*$/.test(url || '')) return '';
    try {
      const parsed = new URL(url);
      return parsed.protocol === 'https:' ? parsed.href : '';
    } catch {
      return '';
    }
  }

  async function fetchActiveAds(client) {
    if (!client) return [];
    if (cache && Date.now() - cacheAt < CACHE_TTL_MS) return cache;
    try {
      const { data, error } = await client
        .from('merchant_ads')
        .select('id,title,subtitle,badge_text,placement,image_url,link_url,starts_at,ends_at,priority')
        .eq('is_active', true)
        .order('priority', { ascending: false })
        .order('created_at', { ascending: false })
        .limit(30);
      if (error) {
        if (['42P01', 'PGRST205'].includes(error.code)) return [];
        return [];
      }
      const now = Date.now();
      cache = (data || []).filter(ad => {
        if (ad.starts_at && Date.parse(ad.starts_at) > now) return false;
        if (ad.ends_at && Date.parse(ad.ends_at) < now) return false;
        return true;
      });
      cacheAt = Date.now();
      return cache;
    } catch {
      return [];
    }
  }

  async function renderSlot(container, placement, client) {
    if (!container || !client) return;
    const ads = (await fetchActiveAds(client)).filter(ad => ad.placement === placement);
    if (!container.isConnected || !ads.length) {
      container.innerHTML = '';
      container.hidden = true;
      return;
    }
    const ad = ads[0];
    const href = safeHttps(ad.link_url);
    const img = safeHttps(ad.image_url);
    const tag = href ? 'a' : 'div';
    const linkAttrs = href ? ` href="${esc(href)}" target="_blank" rel="noopener noreferrer"` : '';
    container.hidden = false;
    container.innerHTML = `<${tag} class="ad-card ui-glass-card" data-ad-id="${esc(ad.id)}"${linkAttrs}>
      ${img ? `<img class="ad-card-thumb" src="${esc(img)}" alt="" loading="lazy">` : ''}
      <div class="ad-card-body">
        <div class="ad-card-top">
          <span class="ad-card-badge">${esc(ad.badge_text || '合作商戶')}</span>
          <strong class="ad-card-title">${esc(ad.title)}</strong>
        </div>
        ${ad.subtitle ? `<p class="ad-card-sub">${esc(ad.subtitle)}</p>` : ''}
      </div>
      ${href ? '<span class="ad-card-chevron" aria-hidden="true">›</span>' : ''}
    </${tag}>`;
    const card = container.querySelector('[data-ad-id]');
    if (card && href) {
      card.addEventListener('click', () => {
        try { client.rpc('increment_merchant_ad_click', { p_ad_id: ad.id }).catch(() => {}); } catch {}
      });
    }
  }

  const PLACEMENTS = {
    home: '首頁精選位',
    weather: '天氣頁橫幅',
    merchants: '漁具店・船家置頂',
  };

  function adStatus(ad) {
    if (!ad.is_active) return { label: '已停用', cls: 'off' };
    const now = Date.now();
    if (ad.starts_at && Date.parse(ad.starts_at) > now) return { label: '待上架', cls: 'wait' };
    if (ad.ends_at && Date.parse(ad.ends_at) < now) return { label: '已到期', cls: 'off' };
    return { label: '刊登中', cls: 'on' };
  }

  function toLocalInput(iso) {
    if (!iso) return '';
    const d = new Date(Date.parse(iso) + 8 * 3600 * 1000);
    return Number.isFinite(d.getTime()) ? d.toISOString().slice(0, 16) : '';
  }

  function fromLocalInput(val) {
    return val ? val + ':00+08:00' : null;
  }

  function renderAdmin(container, { client, escape = esc, notify = () => {} }) {
    let rows = [];
    let editingId = null;

    async function load() {
      container.innerHTML = '<p style="color:var(--mu,#64748b)">載入商家廣告中…</p>';
      try {
        const { data, error } = await client
          .from('merchant_ads')
          .select('*')
          .order('priority', { ascending: false })
          .order('created_at', { ascending: false });
        if (error) {
          if (['42P01', 'PGRST205'].includes(error.code)) {
            container.innerHTML = '<div style="padding:12px"><b>尚未套用資料庫表</b><p style="margin:6px 0 0;color:var(--mu,#64748b)">請先喺 Supabase 測試庫執行 <code>migration-merchant-ads.sql</code>。</p></div>';
            return;
          }
          throw error;
        }
        rows = data || [];
        paint();
      } catch (e) {
        container.innerHTML = '<p style="color:#dc2626">載入失敗：' + escape(e.message || e) + '</p>';
      }
    }

    function paint() {
      const ed = rows.find(r => r.id === editingId) || null;
      const listHtml = rows.length
        ? rows.map(ad => {
            const st = adStatus(ad);
            const period = (ad.starts_at ? toLocalInput(ad.starts_at).replace('T', ' ') : '即時')
              + ' ～ ' + (ad.ends_at ? toLocalInput(ad.ends_at).replace('T', ' ') : '長期');
            return `<div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;padding:12px;border:1px solid var(--ln,#e2e8f0);border-radius:10px;margin-bottom:8px;">
              <div style="min-width:200px;flex:1">
                <div style="display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-bottom:4px">
                  <span style="padding:2px 8px;border-radius:999px;font-size:12px;font-weight:700;background:${st.cls === 'on' ? '#dcfce7;color:#166534' : st.cls === 'wait' ? '#fef3c7;color:#92400e' : '#f1f5f9;color:#475569'}">${st.label}</span>
                  <span style="padding:2px 8px;border-radius:999px;font-size:12px;background:#e0f2fe;color:#075985">${escape(PLACEMENTS[ad.placement] || ad.placement)}</span>
                  <strong>${escape(ad.title)}</strong>
                </div>
                ${ad.subtitle ? `<div style="font-size:13px;color:var(--mu,#475569)">${escape(ad.subtitle)}</div>` : ''}
                <div style="font-size:12px;color:var(--mu,#64748b);margin-top:4px">檔期：${escape(period)} · 權重 ${ad.priority} · 點擊 <b>${ad.clicks || 0}</b> 次</div>
              </div>
              <div style="display:flex;gap:6px;flex-wrap:wrap">
                <button type="button" class="btn" data-ad-edit="${escape(ad.id)}">編輯</button>
                <button type="button" class="btn" data-ad-toggle="${escape(ad.id)}">${ad.is_active ? '停用' : '啟用'}</button>
                <button type="button" class="btn bad" data-ad-del="${escape(ad.id)}">刪除</button>
              </div>
            </div>`;
          }).join('')
        : '<p style="color:var(--mu,#64748b)">暫時未有商家廣告，喺下面新增第一個贊助版位。</p>';

      container.innerHTML = `
        <h3 style="margin:0 0 12px">${ed ? '編輯商家廣告' : '新增商家廣告'}</h3>
        <form id="ad-admin-form" style="display:grid;gap:10px;margin-bottom:18px;padding-bottom:16px;border-bottom:1px solid var(--ln,#e2e8f0)">
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:10px">
            <label class="f">標題 *<input name="title" required maxlength="80" value="${escape(ed?.title || '')}" placeholder="例：西貢 XX 船家週末特價"></label>
            <label class="f">標籤<input name="badge_text" maxlength="20" value="${escape(ed?.badge_text || '合作商戶')}" placeholder="合作商戶 / 推薦船家"></label>
            <label class="f">投放版位<select name="placement">${Object.entries(PLACEMENTS).map(([k, v]) => `<option value="${k}"${(ed?.placement || 'home') === k ? ' selected' : ''}>${v}</option>`).join('')}</select></label>
            <label class="f">排序權重（數字大優先）<input name="priority" type="number" value="${ed?.priority ?? 0}"></label>
          </div>
          <label class="f">簡短副標題／優惠內容<input name="subtitle" maxlength="140" value="${escape(ed?.subtitle || '')}" placeholder="例：釣港用戶報團每人減 $50，包生蝦南極蝦"></label>
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px">
            <label class="f">點擊連結（https://，例如 WhatsApp）<input name="link_url" type="url" value="${escape(ed?.link_url || '')}" placeholder="https://wa.me/852..."></label>
            <label class="f">縮圖網址（https://，選填）<input name="image_url" type="url" value="${escape(ed?.image_url || '')}" placeholder="https://..."></label>
          </div>
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:10px">
            <label class="f">上架時間（香港時間，留空即刻生效）<input name="starts_at" type="datetime-local" value="${toLocalInput(ed?.starts_at)}"></label>
            <label class="f">到期下架時間（香港時間，留空長期有效）<input name="ends_at" type="datetime-local" value="${toLocalInput(ed?.ends_at)}"></label>
          </div>
          <div style="display:flex;gap:8px;align-items:center">
            <button type="submit" class="btn pri">${ed ? '儲存修改' : '新增廣告'}</button>
            ${ed ? '<button type="button" class="btn" id="ad-cancel-edit">取消編輯</button>' : ''}
          </div>
        </form>
        <h3 style="margin:0 0 10px">現有廣告（${rows.length}）</h3>
        <div>${listHtml}</div>`;

      const form = container.querySelector('#ad-admin-form');
      form.onsubmit = async (e) => {
        e.preventDefault();
        const fd = new FormData(form);
        const payload = {
          title: String(fd.get('title') || '').trim(),
          subtitle: String(fd.get('subtitle') || '').trim(),
          badge_text: String(fd.get('badge_text') || '').trim() || '合作商戶',
          placement: String(fd.get('placement') || 'home'),
          priority: Number(fd.get('priority')) || 0,
          link_url: safeHttps(String(fd.get('link_url') || '').trim()) || null,
          image_url: safeHttps(String(fd.get('image_url') || '').trim()) || null,
          starts_at: fromLocalInput(String(fd.get('starts_at') || '')),
          ends_at: fromLocalInput(String(fd.get('ends_at') || '')),
          updated_at: new Date().toISOString(),
        };
        try {
          const q = editingId
            ? client.from('merchant_ads').update(payload).eq('id', editingId)
            : client.from('merchant_ads').insert(payload);
          const { error } = await q;
          if (error) throw error;
          notify(editingId ? '已更新商家廣告' : '已新增商家廣告');
          editingId = null;
          cache = null;
          await load();
        } catch (err) {
          notify('儲存失敗：' + (err.message || err));
        }
      };
      const cancel = container.querySelector('#ad-cancel-edit');
      if (cancel) cancel.onclick = () => { editingId = null; paint(); };
      container.querySelectorAll('[data-ad-edit]').forEach(btn => {
        btn.onclick = () => { editingId = btn.dataset.adEdit; paint(); };
      });
      container.querySelectorAll('[data-ad-toggle]').forEach(btn => {
        btn.onclick = async () => {
          const target = rows.find(r => r.id === btn.dataset.adToggle);
          if (!target) return;
          const { error } = await client.from('merchant_ads').update({ is_active: !target.is_active, updated_at: new Date().toISOString() }).eq('id', target.id);
          if (error) { notify('操作失敗：' + error.message); return; }
          notify(target.is_active ? '已停用' : '已啟用');
          cache = null;
          await load();
        };
      });
      container.querySelectorAll('[data-ad-del]').forEach(btn => {
        btn.onclick = async () => {
          if (!confirm('確定刪除此商家廣告？')) return;
          const { error } = await client.from('merchant_ads').delete().eq('id', btn.dataset.adDel);
          if (error) { notify('刪除失敗：' + error.message); return; }
          notify('已刪除');
          if (editingId === btn.dataset.adDel) editingId = null;
          cache = null;
          await load();
        };
      });
    }

    load();
  }

  window.adsLib = { fetchActiveAds, renderSlot, renderAdmin, clearCache: () => { cache = null; cacheAt = 0; } };
})();
