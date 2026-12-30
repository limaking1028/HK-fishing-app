(() => {
  'use strict';

  const CACHE_TTL_MS = 5 * 60 * 1000;
  const BUCKET = 'merchant-photos';
  const PHOTO_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
  const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
  let cache = null;
  let cacheAt = 0;

  function esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, ch => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[ch]);
  }

  function safeHttps(url) {
    const raw = String(url || '').trim();
    if (!raw) return '';
    let candidate = raw;
    if (/^\d{8}$/.test(raw.replace(/[\s-]/g, ''))) {
      candidate = 'https://wa.me/852' + raw.replace(/[\s-]/g, '');
    } else if (!/^https?:\/\//i.test(raw) && /^[a-z0-9.-]+\.[a-z]{2,}(\/|$)/i.test(raw)) {
      candidate = 'https://' + raw;
    }
    if (!/^https:\/\/[^/\s?#]+[^\s]*$/.test(candidate)) return '';
    try {
      const parsed = new URL(candidate);
      return parsed.protocol === 'https:' ? parsed.href : '';
    } catch {
      return '';
    }
  }

  function openExternalUrl(event, href) {
    if (!href) return;
    const cap = window.Capacitor;
    const browser = cap && cap.Plugins && cap.Plugins.Browser;
    if (cap && typeof cap.isNativePlatform === 'function' && cap.isNativePlatform() && browser && typeof browser.open === 'function') {
      if (event) event.preventDefault();
      browser.open({ url: href }).catch(() => {
        try { window.open(href, '_blank', 'noopener'); } catch {}
      });
    }
  }

  function buildCardHtml(ad, previewMode = false) {
    const href = safeHttps(ad.link_url);
    const img = safeHttps(ad.image_url);
    const layout = ad.layout === 'banner' && img ? 'banner' : 'compact';
    const cta = String(ad.cta_text || '').trim();
    const tag = href && !previewMode ? 'a' : 'div';
    const linkAttrs = href && !previewMode ? ` href="${esc(href)}" target="_blank" rel="noopener noreferrer"` : '';
    const ctaHtml = href
      ? (cta ? `<span class="ad-card-cta">${esc(cta)}</span>` : '<span class="ad-card-chevron" aria-hidden="true">›</span>')
      : (cta ? `<span class="ad-card-cta">${esc(cta)}</span>` : '');

    if (layout === 'banner') {
      return `<${tag} class="ad-card ad-card-banner ui-glass-card" data-ad-id="${esc(ad.id || 'preview')}"${linkAttrs}>
        <div class="ad-card-banner-media"><img class="ad-card-banner-img" src="${esc(img)}" alt="" loading="lazy"></div>
        <div class="ad-card-banner-foot">
          <div class="ad-card-body">
            <div class="ad-card-top">
              <span class="ad-card-badge">${esc(ad.badge_text || '合作商戶')}</span>
              <strong class="ad-card-title">${esc(ad.title || '廣告標題預覽')}</strong>
            </div>
            ${ad.subtitle ? `<p class="ad-card-sub">${esc(ad.subtitle)}</p>` : ''}
          </div>
          ${ctaHtml}
        </div>
      </${tag}>`;
    }

    return `<${tag} class="ad-card ui-glass-card" data-ad-id="${esc(ad.id || 'preview')}"${linkAttrs}>
      ${img ? `<img class="ad-card-thumb" src="${esc(img)}" alt="" loading="lazy">` : ''}
      <div class="ad-card-body">
        <div class="ad-card-top">
          <span class="ad-card-badge">${esc(ad.badge_text || '合作商戶')}</span>
          <strong class="ad-card-title">${esc(ad.title || '廣告標題預覽')}</strong>
        </div>
        ${ad.subtitle ? `<p class="ad-card-sub">${esc(ad.subtitle)}</p>` : ''}
      </div>
      ${ctaHtml}
    </${tag}>`;
  }

  let inFlight = null;
  const activeSlots = new Map();

  async function fetchActiveAds(client, force = false) {
    if (!client) return [];
    if (!force && cache && Date.now() - cacheAt < CACHE_TTL_MS) return cache;
    if (inFlight) return inFlight;
    inFlight = (async () => {
      try {
        const { data, error } = await client
          .from('merchant_ads')
          .select('*')
          .eq('is_active', true)
          .order('priority', { ascending: false })
          .order('created_at', { ascending: false })
          .limit(30);
        if (error) {
          if (['42P01', 'PGRST205'].includes(error.code)) return cache || [];
          return cache || [];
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
        return cache || [];
      } finally {
        inFlight = null;
      }
    })();
    return inFlight;
  }

  function paintSlot(container, allowed, adsList, client) {
    if (!container || !container.isConnected) return;
    const ads = (adsList || []).filter(ad => allowed.includes(ad.placement));
    if (!ads.length) {
      container.innerHTML = '';
      container.hidden = true;
      container.dataset.adSig = '';
      return;
    }
    const ad = ads[0];
    const sig = JSON.stringify([ad.id, ad.updated_at, ad.title, ad.subtitle, ad.badge_text, ad.layout, ad.cta_text, ad.image_url, ad.link_url]);
    if (container.dataset.adSig === sig && !container.hidden) return;
    container.dataset.adSig = sig;
    const href = safeHttps(ad.link_url);
    container.hidden = false;
    container.innerHTML = buildCardHtml(ad, false);
    const card = container.querySelector('[data-ad-id]');
    if (card && href) {
      card.addEventListener('click', (event) => {
        try { client.rpc('increment_merchant_ad_click', { p_ad_id: ad.id }).catch(() => {}); } catch {}
        openExternalUrl(event, href);
      });
    }
  }

  async function renderSlot(container, placement, client) {
    if (!container || !client) return;
    const allowed = Array.isArray(placement) ? placement : [placement];
    activeSlots.set(container, { allowed, client });
    if (cache) paintSlot(container, allowed, cache, client);
    const fresh = await fetchActiveAds(client, true);
    paintSlot(container, allowed, fresh, client);
  }

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible') return;
      for (const [container, meta] of activeSlots.entries()) {
        if (!container.isConnected) { activeSlots.delete(container); continue; }
        renderSlot(container, meta.allowed, meta.client);
      }
    });
  }

  const PLACEMENTS = {
    home: '首頁精選位',
    weather: '天氣頁橫幅',
    shops: '漁具店置頂（入口頁＋漁具店）',
    boats: '船家置頂（入口頁＋船家）',
    merchants: '漁具店・船家通用置頂',
  };

  const LAYOUTS = {
    compact: '精簡卡片（左縮圖＋右文字）',
    banner: '宣傳橫幅（上方大圖＋下方資訊）',
  };

  const CTA_PRESETS = ['WhatsApp 查詢', '領取優惠', '預約船期', '查看詳情'];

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

    async function compressUploadImage(file, maxEdge = 1280, quality = 0.84) {
      if (typeof createImageBitmap !== 'function' && typeof Image !== 'function') return file;
      try {
        let bmp, url = null;
        try { bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
        catch (_) {
          url = URL.createObjectURL(file);
          try { bmp = await new Promise((ok, bad) => { const im = new Image(); im.onload = () => ok(im); im.onerror = bad; im.src = url; }); }
          finally { URL.revokeObjectURL(url); }
        }
        const w0 = bmp.width || bmp.naturalWidth, h0 = bmp.height || bmp.naturalHeight;
        if (!w0 || !h0) return file;
        const k = Math.min(1, maxEdge / Math.max(w0, h0));
        const cv = document.createElement('canvas');
        cv.width = Math.max(1, Math.round(w0 * k));
        cv.height = Math.max(1, Math.round(h0 * k));
        const c2 = cv.getContext('2d');
        c2.drawImage(bmp, 0, 0, cv.width, cv.height);
        if (bmp.close) bmp.close();
        let mime = 'image/webp';
        let blob = await new Promise(ok => cv.toBlob(ok, mime, quality));
        if (!blob || blob.type !== 'image/webp') {
          mime = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
          blob = await new Promise(ok => cv.toBlob(ok, mime, quality));
        }
        if (blob && blob.size < file.size) {
          const ext = PHOTO_TYPES[mime] || 'jpg';
          return new File([blob], 'ad.' + ext, { type: mime });
        }
      } catch (_) {}
      return file;
    }

    async function uploadAdImage(file) {
      if (!PHOTO_TYPES[file.type]) throw new Error('相片只支援 JPG、PNG 或 WebP');
      if (file.size > MAX_PHOTO_BYTES) throw new Error('相片唔可以超過 5MB');
      const ready = await compressUploadImage(file, 1280, 0.84);
      const ext = PHOTO_TYPES[ready.type] || PHOTO_TYPES[file.type];
      const id = (crypto && crypto.randomUUID) ? crypto.randomUUID() : (Date.now() + '-' + Math.random().toString(36).slice(2, 10));
      const path = 'ads/' + id + '.' + ext;
      const bucket = client.storage.from(BUCKET);
      const { error } = await bucket.upload(path, ready, { cacheControl: '31536000', contentType: ready.type, upsert: false });
      if (error) throw error;
      return bucket.getPublicUrl(path).data.publicUrl;
    }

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
            container.innerHTML = '<div style="padding:12px"><b>尚未套用資料庫表</b><p style="margin:6px 0 0;color:var(--mu,#64748b)">請先喺 Supabase 執行 <code>migration-merchant-ads.sql</code>。</p></div>';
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
            const img = safeHttps(ad.image_url);
            const layoutLabel = ad.layout === 'banner' ? '大圖橫幅' : '精簡卡片';
            return `<div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;padding:12px;border:1px solid var(--ln,#e2e8f0);border-radius:10px;margin-bottom:8px;">
              ${img ? `<img src="${escape(img)}" alt="" style="width:64px;height:48px;object-fit:cover;border-radius:8px;flex:none;border:1px solid var(--ln,#e2e8f0)">` : ''}
              <div style="min-width:200px;flex:1">
                <div style="display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-bottom:4px">
                  <span style="padding:2px 8px;border-radius:999px;font-size:12px;font-weight:700;background:${st.cls === 'on' ? '#dcfce7;color:#166534' : st.cls === 'wait' ? '#fef3c7;color:#92400e' : '#f1f5f9;color:#475569'}">${st.label}</span>
                  <span style="padding:2px 8px;border-radius:999px;font-size:12px;background:#e0f2fe;color:#075985">${escape(PLACEMENTS[ad.placement] || ad.placement)}</span>
                  <span style="padding:2px 7px;border-radius:999px;font-size:11px;background:#f3e8ff;color:#6b21a8">${layoutLabel}</span>
                  <strong>${escape(ad.title)}</strong>
                </div>
                ${ad.subtitle ? `<div style="font-size:13px;color:var(--mu,#475569)">${escape(ad.subtitle)}</div>` : ''}
                <div style="font-size:12px;color:var(--mu,#64748b);margin-top:4px">檔期：${escape(period)} · 權重 ${ad.priority}${ad.cta_text ? ' · 按鈕「' + escape(ad.cta_text) + '」' : ''} · 點擊 <b>${ad.clicks || 0}</b> 次</div>
                ${ad.admin_note ? `<div style="font-size:12px;color:#0f766e;margin-top:3px">備註：${escape(ad.admin_note)}</div>` : ''}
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
        <form id="ad-admin-form" style="display:grid;gap:12px;margin-bottom:18px;padding-bottom:16px;border-bottom:1px solid var(--ln,#e2e8f0)">
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px">
            <label class="f">標題 *<input name="title" required maxlength="80" value="${escape(ed?.title || '')}" placeholder="例：西貢 XX 船家週末特價"></label>
            <label class="f">標籤<input name="badge_text" maxlength="20" value="${escape(ed?.badge_text || '合作商戶')}" placeholder="合作商戶 / 推薦船家"></label>
            <label class="f">投放版位<select name="placement">${Object.entries(PLACEMENTS).map(([k, v]) => `<option value="${k}"${(ed?.placement || 'home') === k ? ' selected' : ''}>${v}</option>`).join('')}</select></label>
            <label class="f">顯示版式<select name="layout">${Object.entries(LAYOUTS).map(([k, v]) => `<option value="${k}"${(ed?.layout || 'compact') === k ? ' selected' : ''}>${v}</option>`).join('')}</select></label>
            <label class="f">排序權重（大優先）<input name="priority" type="number" value="${ed?.priority ?? 0}"></label>
          </div>
          <label class="f">副標題／優惠內容<input name="subtitle" maxlength="140" value="${escape(ed?.subtitle || '')}" placeholder="例：釣港用戶報團每人減 $50，包生蝦南極蝦"></label>
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px">
            <div class="f">
              <label for="ad-link-input">點擊連結（網址或直接入 8 位香港 WhatsApp）</label>
              <div style="display:flex;gap:6px">
                <input id="ad-link-input" name="link_url" type="text" style="flex:1" value="${escape(ed?.link_url || '')}" placeholder="https://wa.me/85291234567 或 91234567">
                <button type="button" class="btn sm" id="ad-wa-btn" title="將 8 位香港電話轉成 WhatsApp 連結">轉 WhatsApp</button>
              </div>
            </div>
            <div class="f">
              <label for="ad-cta-input">行動按鈕文字（選填，留空顯示 ›）</label>
              <input id="ad-cta-input" name="cta_text" maxlength="24" value="${escape(ed?.cta_text || '')}" placeholder="例：WhatsApp 查詢">
              <div style="display:flex;flex-wrap:wrap;gap:4px;margin-top:4px">
                ${CTA_PRESETS.map(p => `<button type="button" class="btn sm" data-cta-preset="${escape(p)}" style="padding:2px 7px;font-size:11px">${escape(p)}</button>`).join('')}
              </div>
            </div>
          </div>
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:10px;align-items:end">
            <div class="f">
              <label>廣告圖片（JPG / PNG / WebP，最多 5MB）</label>
              <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center">
                <input type="file" id="ad-img-file" accept="image/jpeg,image/png,image/webp" style="max-width:220px">
                <button type="button" class="btn sm" id="ad-img-clear"${ed?.image_url ? '' : ' hidden'}>移除圖片</button>
                <span id="ad-img-status" style="font-size:12px;color:var(--mu,#64748b)"></span>
              </div>
            </div>
            <label class="f">圖片網址（上傳後自動填入，亦可手動貼 https://）<input name="image_url" id="ad-img-url" type="url" value="${escape(ed?.image_url || '')}" placeholder="https://..."></label>
          </div>
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:10px">
            <label class="f">上架時間（香港時間，留空即刻生效）<input name="starts_at" type="datetime-local" value="${toLocalInput(ed?.starts_at)}"></label>
            <label class="f">到期下架時間（香港時間，留空長期有效）<input name="ends_at" type="datetime-local" value="${toLocalInput(ed?.ends_at)}"></label>
          </div>
          <label class="f">內部備註（只喺後台顯示，App 用戶睇唔到）<input name="admin_note" maxlength="300" value="${escape(ed?.admin_note || '')}" placeholder="例：陳生 9123-4567 · 12月收費 $300 已 PayMe"></label>
          <div>
            <div style="font-size:12px;font-weight:700;color:var(--mu,#64748b);margin-bottom:6px">App 即時預覽（深色海洋背景）</div>
            <div id="ad-live-preview" style="padding:14px;border-radius:12px;background:linear-gradient(160deg,#082032,#0e334d);max-width:420px"></div>
          </div>
          <div style="display:flex;gap:8px;align-items:center">
            <button type="submit" class="btn pri" id="ad-submit-btn">${ed ? '儲存修改' : '新增廣告'}</button>
            ${ed ? '<button type="button" class="btn" id="ad-cancel-edit">取消編輯</button>' : ''}
          </div>
        </form>
        <h3 style="margin:0 0 10px">現有廣告（${rows.length}）</h3>
        <div>${listHtml}</div>`;

      const form = container.querySelector('#ad-admin-form');
      const previewEl = container.querySelector('#ad-live-preview');
      const imgFile = container.querySelector('#ad-img-file');
      const imgUrl = container.querySelector('#ad-img-url');
      const imgClear = container.querySelector('#ad-img-clear');
      const imgStatus = container.querySelector('#ad-img-status');
      const linkInput = container.querySelector('#ad-link-input');
      const ctaInput = container.querySelector('#ad-cta-input');

      function updatePreview() {
        const fd = new FormData(form);
        const draft = {
          title: String(fd.get('title') || '').trim(),
          subtitle: String(fd.get('subtitle') || '').trim(),
          badge_text: String(fd.get('badge_text') || '').trim() || '合作商戶',
          layout: String(fd.get('layout') || 'compact'),
          cta_text: String(fd.get('cta_text') || '').trim(),
          link_url: safeHttps(String(fd.get('link_url') || '')),
          image_url: safeHttps(String(fd.get('image_url') || '')),
        };
        imgClear.hidden = !imgUrl.value.trim();
        const isBanner = draft.layout === 'banner' && draft.image_url;
        const badgeStyle = 'padding:1px 6px;border-radius:999px;background:rgba(251,191,36,.2);border:1px solid rgba(251,191,36,.45);color:#fde68a;font-size:10px;font-weight:700';
        const ctaHtml = draft.cta_text
          ? `<span style="padding:5px 10px;border-radius:999px;background:linear-gradient(135deg,#f59e0b,#fbbf24);color:#0b1f2e;font-size:12px;font-weight:800;white-space:nowrap;flex:none">${escape(draft.cta_text)}</span>`
          : (draft.link_url ? '<span style="font-size:18px;color:#fcd34d;flex:none">›</span>' : '');
        if (isBanner) {
          previewEl.innerHTML = `<div style="border-radius:14px;overflow:hidden;border:1px solid rgba(255,255,255,.16);background:rgba(15,43,66,.78);color:#fff">
            <img src="${escape(draft.image_url)}" alt="" style="width:100%;aspect-ratio:16/9;object-fit:cover;display:block">
            <div style="display:flex;align-items:center;gap:10px;padding:10px 12px">
              <div style="flex:1;min-width:0">
                <div style="display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-bottom:2px"><span style="${badgeStyle}">${escape(draft.badge_text)}</span><strong style="font-size:14px">${escape(draft.title || '廣告標題預覽')}</strong></div>
                ${draft.subtitle ? `<p style="margin:0;font-size:12px;color:#cbe3f2;line-height:1.4">${escape(draft.subtitle)}</p>` : ''}
              </div>
              ${ctaHtml}
            </div>
          </div>`;
        } else {
          previewEl.innerHTML = `<div style="display:flex;align-items:center;gap:10px;padding:10px 12px;border-radius:14px;border:1px solid rgba(255,255,255,.16);background:rgba(15,43,66,.78);color:#fff">
            ${draft.image_url ? `<img src="${escape(draft.image_url)}" alt="" style="width:54px;height:54px;object-fit:cover;border-radius:9px;flex:none">` : ''}
            <div style="flex:1;min-width:0">
              <div style="display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-bottom:2px"><span style="${badgeStyle}">${escape(draft.badge_text)}</span><strong style="font-size:14px">${escape(draft.title || '廣告標題預覽')}</strong></div>
              ${draft.subtitle ? `<p style="margin:0;font-size:12px;color:#cbe3f2;line-height:1.4">${escape(draft.subtitle)}</p>` : ''}
            </div>
            ${ctaHtml}
          </div>`;
        }
      }
      updatePreview();
      form.addEventListener('input', updatePreview);
      form.addEventListener('change', updatePreview);

      container.querySelector('#ad-wa-btn').onclick = () => {
        const digits = linkInput.value.replace(/\D/g, '');
        if (/^\d{8}$/.test(digits)) {
          linkInput.value = 'https://wa.me/852' + digits;
          updatePreview();
          notify('已轉為香港 WhatsApp 連結');
        } else if (/^852\d{8}$/.test(digits)) {
          linkInput.value = 'https://wa.me/' + digits;
          updatePreview();
          notify('已轉為香港 WhatsApp 連結');
        } else {
          notify('請先輸入 8 位香港電話號碼（例如 91234567）');
        }
      };

      container.querySelectorAll('[data-cta-preset]').forEach(btn => {
        btn.onclick = () => { ctaInput.value = btn.dataset.ctaPreset; updatePreview(); };
      });

      imgFile.onchange = async () => {
        const file = imgFile.files && imgFile.files[0];
        if (!file) return;
        imgStatus.textContent = '上傳圖片中…';
        try {
          const publicUrl = await uploadAdImage(file);
          imgUrl.value = publicUrl;
          imgStatus.textContent = '上傳成功';
          updatePreview();
          notify('圖片已上傳，記得按儲存');
        } catch (err) {
          imgStatus.textContent = '上傳失敗';
          notify('圖片上傳失敗：' + (err.message || err));
        } finally {
          imgFile.value = '';
        }
      };

      imgClear.onclick = () => {
        imgUrl.value = '';
        imgStatus.textContent = '';
        updatePreview();
      };

      form.onsubmit = async (e) => {
        e.preventDefault();
        const fd = new FormData(form);
        const rawLink = String(fd.get('link_url') || '').trim();
        const normalizedLink = safeHttps(rawLink);
        if (rawLink && !normalizedLink) {
          notify('連結格式唔正確，請輸入 https:// 網址或 8 位香港電話');
          linkInput.focus();
          return;
        }
        const basePayload = {
          title: String(fd.get('title') || '').trim(),
          subtitle: String(fd.get('subtitle') || '').trim(),
          badge_text: String(fd.get('badge_text') || '').trim() || '合作商戶',
          placement: String(fd.get('placement') || 'home'),
          priority: Number(fd.get('priority')) || 0,
          link_url: normalizedLink || null,
          image_url: safeHttps(String(fd.get('image_url') || '').trim()) || null,
          starts_at: fromLocalInput(String(fd.get('starts_at') || '')),
          ends_at: fromLocalInput(String(fd.get('ends_at') || '')),
          updated_at: new Date().toISOString(),
        };
        const fullPayload = Object.assign({}, basePayload, {
          layout: String(fd.get('layout') || 'compact'),
          cta_text: String(fd.get('cta_text') || '').trim(),
          admin_note: String(fd.get('admin_note') || '').trim(),
        });
        const submitBtn = container.querySelector('#ad-submit-btn');
        if (submitBtn) submitBtn.disabled = true;
        try {
          const runSave = (p) => editingId
            ? client.from('merchant_ads').update(p).eq('id', editingId)
            : client.from('merchant_ads').insert(p);
          let { error } = await runSave(fullPayload);
          if (error && (error.code === '42703' || error.code === 'PGRST204' || /layout|cta_text|admin_note/i.test(error.message || ''))) {
            const retry = await runSave(basePayload);
            error = retry.error;
            if (!error) notify('已儲存基本欄位（執行 migration-merchant-ads-v2.sql 後即可儲存版式／按鈕／備註）');
          } else if (!error) {
            notify(editingId ? '已更新商家廣告' : '已新增商家廣告');
          }
          if (error) throw error;
          editingId = null;
          cache = null;
          await load();
        } catch (err) {
          notify('儲存失敗：' + (err.message || err));
        } finally {
          if (submitBtn) submitBtn.disabled = false;
        }
      };

      const cancel = container.querySelector('#ad-cancel-edit');
      if (cancel) cancel.onclick = () => { editingId = null; paint(); };
      container.querySelectorAll('[data-ad-edit]').forEach(btn => {
        btn.onclick = () => { editingId = btn.dataset.adEdit; paint(); form.scrollIntoView({ behavior: 'smooth', block: 'start' }); };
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
