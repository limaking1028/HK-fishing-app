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

  const TIME_SLOTS = Array.from({ length: 24 }, (_, h) => String(h).padStart(2, '0') + ':00').concat(['23:59']);

  function toLocalInput(iso) {
    if (!iso) return '';
    const d = new Date(Date.parse(iso) + 8 * 3600 * 1000);
    return Number.isFinite(d.getTime()) ? d.toISOString().slice(0, 16) : '';
  }

  function splitHkDateTime(iso, defaultTime) {
    const local = toLocalInput(iso);
    if (!local) return { date: '', time: defaultTime };
    return { date: local.slice(0, 10), time: local.slice(11, 16) || defaultTime };
  }

  function buildTimeOptions(selected) {
    const list = TIME_SLOTS.includes(selected) ? TIME_SLOTS : [selected, ...TIME_SLOTS].sort();
    return list.map(t => `<option value="${t}"${t === selected ? ' selected' : ''}>${t}</option>`).join('');
  }

  function hkNowParts() {
    const hk = new Date(Date.now() + 8 * 3600 * 1000);
    const pad = n => String(n).padStart(2, '0');
    return {
      date: `${hk.getUTCFullYear()}-${pad(hk.getUTCMonth() + 1)}-${pad(hk.getUTCDate())}`,
      time: `${pad(hk.getUTCHours())}:${pad(hk.getUTCMinutes())}`,
    };
  }

  function shiftDateStr(baseDateStr, addDays = 0, addMonths = 0) {
    let dt;
    if (/^\d{4}-\d{2}-\d{2}$/.test(String(baseDateStr || '').trim())) {
      const [y, m, d] = baseDateStr.split('-').map(Number);
      dt = new Date(Date.UTC(y, m - 1, d));
    } else {
      const now = hkNowParts().date.split('-').map(Number);
      dt = new Date(Date.UTC(now[0], now[1] - 1, now[2]));
    }
    if (addMonths) {
      const targetDay = dt.getUTCDate();
      dt.setUTCDate(1);
      dt.setUTCMonth(dt.getUTCMonth() + addMonths);
      const lastDay = new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth() + 1, 0)).getUTCDate();
      dt.setUTCDate(Math.min(targetDay, lastDay));
    }
    if (addDays) dt.setUTCDate(dt.getUTCDate() + addDays);
    const pad = n => String(n).padStart(2, '0');
    return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
  }

  function combineHkDateTime(dateStr, timeStr, fallbackTime) {
    const d = String(dateStr || '').trim();
    if (!d) return null;
    const rawT = String(timeStr || '').trim();
    const t = /^\d{2}:\d{2}$/.test(rawT) ? rawT : fallbackTime;
    return `${d}T${t}:00+08:00`;
  }

  function renderAdmin(container, { client, escape = esc, notify = () => {} }) {
    let rows = [];
    let editingId = null;
    let filterPay = 'all';
    let metaMap = new Map();
    let metaSupported = true;

    async function loadMetaMap() {
      metaMap = new Map();
      metaSupported = true;
      try {
        const { data, error } = await client
          .from('business_admin_meta')
          .select('entity_id,is_paid,paid_at,admin_note')
          .eq('entity_type', 'ad');
        if (error) {
          if (['42P01', 'PGRST205'].includes(error.code)) {
            metaSupported = false;
            return;
          }
          throw error;
        }
        (data || []).forEach(item => {
          if (item?.entity_id) metaMap.set(item.entity_id, item);
        });
      } catch (err) {
        if (['42P01', 'PGRST205'].includes(err?.code)) metaSupported = false;
      }
    }

    async function upsertMeta(entityId, meta) {
      if (!metaSupported) return false;
      const today = hkNowParts().date;
      const payload = {
        entity_type: 'ad',
        entity_id: entityId,
        is_paid: Boolean(meta.is_paid),
        paid_at: meta.is_paid ? (meta.paid_at || today) : null,
        admin_note: String(meta.admin_note || '').trim().slice(0, 500),
        updated_at: new Date().toISOString(),
      };
      const { error } = await client
        .from('business_admin_meta')
        .upsert(payload, { onConflict: 'entity_type,entity_id' });
      if (error) {
        if (['42P01', 'PGRST205'].includes(error.code)) {
          metaSupported = false;
          return false;
        }
        throw error;
      }
      metaMap.set(entityId, payload);
      return true;
    }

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
        const [{ data, error }] = await Promise.all([
          client
            .from('merchant_ads')
            .select('*')
            .order('priority', { ascending: false })
            .order('created_at', { ascending: false }),
          loadMetaMap(),
        ]);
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
      const edMeta = ed ? (metaMap.get(ed.id) || {}) : {};
      let edPaidState = Boolean(edMeta.is_paid);
      const paidCount = rows.filter(r => metaMap.get(r.id)?.is_paid).length;
      const unpaidCount = rows.length - paidCount;
      const filteredRows = rows.filter(r => {
        if (!metaSupported || filterPay === 'all') return true;
        const paid = Boolean(metaMap.get(r.id)?.is_paid);
        return filterPay === 'paid' ? paid : !paid;
      });
      const listHtml = filteredRows.length
        ? filteredRows.map(ad => {
            const st = adStatus(ad);
            const meta = metaMap.get(ad.id) || {};
            const isPaid = Boolean(meta.is_paid);
            const noteText = (meta.admin_note || ad.admin_note || '').trim();
            const period = (ad.starts_at ? toLocalInput(ad.starts_at).replace('T', ' ') : '即時')
              + ' ～ ' + (ad.ends_at ? toLocalInput(ad.ends_at).replace('T', ' ') : '長期');
            const img = safeHttps(ad.image_url);
            const layoutLabel = ad.layout === 'banner' ? '大圖橫幅' : '精簡卡片';
            return `<div class="ad-item-card">
              ${img ? `<img src="${escape(img)}" alt="" class="ad-item-thumb">` : ''}
              <div class="ad-item-main">
                <div class="ad-item-top">
                  <span class="ad-pill ad-pill-${st.cls}">${st.label}</span>
                  <span class="ad-pill ad-pill-place">${escape(PLACEMENTS[ad.placement] || ad.placement)}</span>
                  <span class="ad-pill ad-pill-layout">${layoutLabel}</span>
                  <strong class="ad-item-title">${escape(ad.title)}</strong>
                </div>
                ${ad.subtitle ? `<div class="ad-item-sub">${escape(ad.subtitle)}</div>` : ''}
                <div class="ad-item-meta">檔期：${escape(period)} · 權重 ${ad.priority}${ad.cta_text ? ' · 按鈕「' + escape(ad.cta_text) + '」' : ''} · 點擊 <b>${ad.clicks || 0}</b> 次</div>
                ${noteText ? `<div class="ad-item-note">備註：${escape(noteText)}</div>` : ''}
              </div>
              <div class="ad-item-actions">
                ${metaSupported ? `<button type="button" class="mer-pay-btn ${isPaid ? 'is-paid' : ''}" data-ad-pay="${escape(ad.id)}" title="${isPaid && meta.paid_at ? '收款日期：' + escape(meta.paid_at) : '點擊標記已收款'}">${isPaid ? '✓ 已收款' : '未收款'}${isPaid && meta.paid_at ? `<small>${escape(meta.paid_at.slice(5))}</small>` : ''}</button>` : ''}
                <button type="button" class="btn sm" data-ad-edit="${escape(ad.id)}">編輯</button>
                <button type="button" class="btn sm" data-ad-toggle="${escape(ad.id)}">${ad.is_active ? '停用' : '啟用'}</button>
                <button type="button" class="btn sm bad" data-ad-del="${escape(ad.id)}">刪除</button>
              </div>
            </div>`;
          }).join('')
        : `<p class="ad-empty">${rows.length ? '呢個收款篩選條件暫無廣告。' : '暫時未有商家廣告，喺上面填寫表單新增第一個贊助版位。'}</p>`;

      const stParts = splitHkDateTime(ed?.starts_at, '00:00');
      const edParts = splitHkDateTime(ed?.ends_at, '23:59');
      const edNote = (edMeta.admin_note || ed?.admin_note || '');
      const payChip = (val, label) =>
        `<button type="button" class="chip" data-ad-fp="${val}" aria-pressed="${filterPay === val}">${label}</button>`;

      container.innerHTML = `
        <div class="ad-admin-head">
          <h3>${ed ? '編輯商家廣告' : '新增商家廣告'}</h3>
          <p class="ad-admin-sub">填寫以下資料後即可喺 App 指定版位展示，底部可即時預覽效果。</p>
        </div>
        <form id="ad-admin-form" class="ad-form">
          <section class="ad-sec">
            <h4 class="ad-sec-title">1. 廣告內容</h4>
            <div class="ad-grid ad-grid-title">
              <div class="ad-field">
                <label for="ad-title-input">標題 <span class="ad-req">*</span></label>
                <input id="ad-title-input" name="title" required maxlength="80" value="${escape(ed?.title || '')}" placeholder="例：西貢 XX 船家週末特價">
              </div>
              <div class="ad-field">
                <label for="ad-badge-input">左上角標籤</label>
                <input id="ad-badge-input" name="badge_text" maxlength="20" value="${escape(ed?.badge_text || '合作商戶')}" placeholder="合作商戶 / 推薦船家">
              </div>
            </div>
            <div class="ad-field">
              <label for="ad-sub-input">副標題／優惠內容</label>
              <input id="ad-sub-input" name="subtitle" maxlength="140" value="${escape(ed?.subtitle || '')}" placeholder="例：釣港用戶報團每人減 $50，包生蝦南極蝦">
            </div>
          </section>

          <section class="ad-sec">
            <h4 class="ad-sec-title">2. 投放版位與顯示樣式</h4>
            <div class="ad-grid ad-grid-3">
              <div class="ad-field">
                <label for="ad-placement-input">投放版位</label>
                <select id="ad-placement-input" name="placement">${Object.entries(PLACEMENTS).map(([k, v]) => `<option value="${k}"${(ed?.placement || 'home') === k ? ' selected' : ''}>${v}</option>`).join('')}</select>
              </div>
              <div class="ad-field">
                <label for="ad-layout-input">顯示版式</label>
                <select id="ad-layout-input" name="layout">${Object.entries(LAYOUTS).map(([k, v]) => `<option value="${k}"${(ed?.layout || 'compact') === k ? ' selected' : ''}>${v}</option>`).join('')}</select>
              </div>
              <div class="ad-field">
                <label for="ad-priority-input">排序權重（數字愈大愈優先）</label>
                <input id="ad-priority-input" name="priority" type="number" value="${ed?.priority ?? 0}">
              </div>
            </div>
          </section>

          <section class="ad-sec">
            <h4 class="ad-sec-title">3. 點擊連結、按鈕與圖片</h4>
            <div class="ad-grid ad-grid-2">
              <div class="ad-field">
                <label for="ad-link-input">點擊連結（網址或 8 位香港 WhatsApp）</label>
                <div class="ad-inline-group">
                  <input id="ad-link-input" name="link_url" type="text" value="${escape(ed?.link_url || '')}" placeholder="https://wa.me/85291234567 或 91234567">
                  <button type="button" class="btn" id="ad-wa-btn" title="將 8 位香港電話轉成 WhatsApp 連結">轉 WhatsApp</button>
                </div>
              </div>
              <div class="ad-field">
                <label for="ad-cta-input">行動按鈕文字（選填，留空顯示 ›）</label>
                <input id="ad-cta-input" name="cta_text" maxlength="24" value="${escape(ed?.cta_text || '')}" placeholder="例：WhatsApp 查詢">
                <div class="ad-presets">
                  ${CTA_PRESETS.map(p => `<button type="button" class="btn sm" data-cta-preset="${escape(p)}">${escape(p)}</button>`).join('')}
                </div>
              </div>
            </div>
            <div class="ad-grid ad-grid-2">
              <div class="ad-field">
                <label for="ad-img-file">上傳廣告圖片（JPG / PNG / WebP，最多 5MB）</label>
                <div class="ad-file-row">
                  <input type="file" id="ad-img-file" accept="image/jpeg,image/png,image/webp">
                  <button type="button" class="btn sm" id="ad-img-clear"${ed?.image_url ? '' : ' hidden'}>移除圖片</button>
                  <span id="ad-img-status" class="ad-hint"></span>
                </div>
              </div>
              <div class="ad-field">
                <label for="ad-img-url">圖片網址（上傳後自動填入，亦可手動貼）</label>
                <input name="image_url" id="ad-img-url" type="url" value="${escape(ed?.image_url || '')}" placeholder="https://...">
              </div>
            </div>
          </section>

          <section class="ad-sec">
            <h4 class="ad-sec-title">4. 投放檔期與內部備註</h4>
            <div class="ad-grid ad-grid-2">
              <div class="ad-field">
                <label for="ad-starts-date">上架時間（香港時間，留空即刻生效）</label>
                <div class="ad-dt-row">
                  <input id="ad-starts-date" name="starts_date" type="date" value="${stParts.date}" aria-label="上架日期">
                  <select id="ad-starts-time" name="starts_time" aria-label="上架時間">${buildTimeOptions(stParts.time)}</select>
                </div>
                <div class="ad-presets">
                  <button type="button" class="btn sm" data-start-preset="now">今日即刻</button>
                  <button type="button" class="btn sm" data-start-preset="tomorrow">明日 00:00</button>
                  <button type="button" class="btn sm" data-start-preset="clear">清除（即刻生效）</button>
                </div>
              </div>
              <div class="ad-field">
                <label for="ad-ends-date">到期下架時間（香港時間，留空長期有效）</label>
                <div class="ad-dt-row">
                  <input id="ad-ends-date" name="ends_date" type="date" value="${edParts.date}" aria-label="下架日期">
                  <select id="ad-ends-time" name="ends_time" aria-label="下架時間">${buildTimeOptions(edParts.time)}</select>
                </div>
                <div class="ad-presets">
                  <button type="button" class="btn sm" data-end-preset="7d">+7 日</button>
                  <button type="button" class="btn sm" data-end-preset="1m">+1 個月</button>
                  <button type="button" class="btn sm" data-end-preset="3m">+3 個月</button>
                  <button type="button" class="btn sm" data-end-preset="clear">長期有效（清除）</button>
                </div>
              </div>
            </div>
            <div class="ad-grid ad-grid-2">
              <div class="ad-field">
                <label>收款狀態（只限後台）</label>
                <div>
                  <button type="button" id="ad-paid-toggle" class="mer-pay-btn is-lg ${edPaidState ? 'is-paid' : ''}" aria-pressed="${edPaidState}">${edPaidState ? '✓ 已收款' : '未收款（點擊標記已收款）'}</button>
                  <input type="hidden" name="is_paid" id="ad-is-paid-val" value="${edPaidState ? '1' : '0'}">
                </div>
              </div>
              <div class="ad-field" id="ad-paid-at-wrap"${edPaidState ? '' : ' hidden'}>
                <label for="ad-paid-at">收款日期（選填）</label>
                <input id="ad-paid-at" name="paid_at" type="date" value="${escape(edMeta.paid_at || (edPaidState ? hkNowParts().date : ''))}">
              </div>
            </div>
            <div class="ad-field">
              <label for="ad-note-input">內部備註（只喺後台顯示，App 用戶睇唔到）</label>
              <input id="ad-note-input" name="admin_note" maxlength="300" value="${escape(edNote)}" placeholder="例：陳生 9123-4567 · 12 月收費 $300 已 PayMe">
            </div>
          </section>

          <div class="ad-preview-box">
            <div class="ad-preview-label">App 即時預覽（深色海洋背景）</div>
            <div id="ad-live-preview" class="ad-preview-stage"></div>
          </div>

          <div class="ad-submit-row">
            <button type="submit" class="btn pri" id="ad-submit-btn">${ed ? '儲存修改' : '新增廣告'}</button>
            ${ed ? '<button type="button" class="btn" id="ad-cancel-edit">取消編輯</button>' : ''}
          </div>
        </form>
        <div class="ad-list-section">
          <div class="ad-list-head">
            <h3>現有廣告（${rows.length}）</h3>
            ${metaSupported ? `<div class="chips" role="group" aria-label="廣告收款篩選">
              ${payChip('all', `全部 (${rows.length})`)}
              ${payChip('paid', `已收款 (${paidCount})`)}
              ${payChip('unpaid', `未收款 (${unpaidCount})`)}
            </div>` : ''}
          </div>
          <div class="ad-list">${listHtml}</div>
        </div>`;

      const form = container.querySelector('#ad-admin-form');
      const previewEl = container.querySelector('#ad-live-preview');
      const imgFile = container.querySelector('#ad-img-file');
      const imgUrl = container.querySelector('#ad-img-url');
      const imgClear = container.querySelector('#ad-img-clear');
      const imgStatus = container.querySelector('#ad-img-status');
      const linkInput = container.querySelector('#ad-link-input');
      const ctaInput = container.querySelector('#ad-cta-input');
      const startsDate = container.querySelector('#ad-starts-date');
      const startsTime = container.querySelector('#ad-starts-time');
      const endsDate = container.querySelector('#ad-ends-date');
      const endsTime = container.querySelector('#ad-ends-time');

      function setTimeSelect(sel, val) {
        if (!sel || !val) return;
        if (!Array.from(sel.options).some(o => o.value === val)) {
          const opt = document.createElement('option');
          opt.value = val;
          opt.textContent = val;
          sel.insertBefore(opt, sel.firstChild);
        }
        sel.value = val;
      }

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

      container.querySelectorAll('[data-start-preset]').forEach(btn => {
        btn.onclick = () => {
          const mode = btn.dataset.startPreset;
          if (mode === 'now') {
            const now = hkNowParts();
            startsDate.value = now.date;
            setTimeSelect(startsTime, now.time);
          } else if (mode === 'tomorrow') {
            startsDate.value = shiftDateStr('', 1, 0);
            setTimeSelect(startsTime, '00:00');
          } else {
            startsDate.value = '';
            setTimeSelect(startsTime, '00:00');
          }
        };
      });

      container.querySelectorAll('[data-end-preset]').forEach(btn => {
        btn.onclick = () => {
          const mode = btn.dataset.endPreset;
          const base = startsDate.value || '';
          if (mode === '7d') {
            endsDate.value = shiftDateStr(base, 7, 0);
            setTimeSelect(endsTime, '23:59');
          } else if (mode === '1m') {
            endsDate.value = shiftDateStr(base, 0, 1);
            setTimeSelect(endsTime, '23:59');
          } else if (mode === '3m') {
            endsDate.value = shiftDateStr(base, 0, 3);
            setTimeSelect(endsTime, '23:59');
          } else {
            endsDate.value = '';
            setTimeSelect(endsTime, '23:59');
          }
        };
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
        const startsAt = combineHkDateTime(fd.get('starts_date'), fd.get('starts_time'), '00:00');
        const endsAt = combineHkDateTime(fd.get('ends_date'), fd.get('ends_time'), '23:59');
        if (startsAt && endsAt && Date.parse(endsAt) < Date.parse(startsAt)) {
          notify('到期下架時間唔可以早過上架時間');
          endsDate.focus();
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
          starts_at: startsAt,
          ends_at: endsAt,
          updated_at: new Date().toISOString(),
        };
        const fullPayload = Object.assign({}, basePayload, {
          layout: String(fd.get('layout') || 'compact'),
          cta_text: String(fd.get('cta_text') || '').trim(),
          admin_note: String(fd.get('admin_note') || '').trim(),
        });
        const isPaid = String(fd.get('is_paid') || '') === '1';
        const paidAt = isPaid ? (String(fd.get('paid_at') || '').trim() || hkNowParts().date) : null;
        const noteVal = String(fd.get('admin_note') || '').trim();
        const submitBtn = container.querySelector('#ad-submit-btn');
        if (submitBtn) submitBtn.disabled = true;
        try {
          const runSave = (p) => (editingId
            ? client.from('merchant_ads').update(p).eq('id', editingId)
            : client.from('merchant_ads').insert(p)
          ).select('id').single();
          let { data: savedRow, error } = await runSave(fullPayload);
          if (error && (error.code === '42703' || error.code === 'PGRST204' || /layout|cta_text|admin_note/i.test(error.message || ''))) {
            const retry = await runSave(basePayload);
            savedRow = retry.data;
            error = retry.error;
            if (!error) notify('已儲存基本欄位（執行 migration-merchant-ads-v2.sql 後即可儲存版式／按鈕／備註）');
          } else if (!error) {
            notify(editingId ? '已更新商家廣告' : '已新增商家廣告');
          }
          if (error) throw error;
          const savedId = savedRow?.id || editingId;
          if (savedId && (isPaid || noteVal || metaMap.has(savedId))) {
            await upsertMeta(savedId, { is_paid: isPaid, paid_at: paidAt, admin_note: noteVal });
          }
          editingId = null;
          cache = null;
          await load();
        } catch (err) {
          notify('儲存失敗：' + (err.message || err));
        } finally {
          if (submitBtn) submitBtn.disabled = false;
        }
      };

      const adPaidToggle = container.querySelector('#ad-paid-toggle');
      const adPaidHidden = container.querySelector('#ad-is-paid-val');
      const adPaidAtWrap = container.querySelector('#ad-paid-at-wrap');
      const adPaidAtInput = container.querySelector('#ad-paid-at');
      if (adPaidToggle) {
        adPaidToggle.onclick = () => {
          edPaidState = !edPaidState;
          adPaidHidden.value = edPaidState ? '1' : '0';
          adPaidToggle.classList.toggle('is-paid', edPaidState);
          adPaidToggle.setAttribute('aria-pressed', String(edPaidState));
          adPaidToggle.textContent = edPaidState ? '✓ 已收款' : '未收款（點擊標記已收款）';
          if (adPaidAtWrap) adPaidAtWrap.hidden = !edPaidState;
          if (edPaidState && adPaidAtInput && !adPaidAtInput.value) {
            adPaidAtInput.value = hkNowParts().date;
          }
        };
      }

      const cancel = container.querySelector('#ad-cancel-edit');
      if (cancel) cancel.onclick = () => { editingId = null; paint(); };
      container.querySelectorAll('[data-ad-fp]').forEach(btn => {
        btn.onclick = () => { filterPay = btn.dataset.adFp; paint(); };
      });
      container.querySelectorAll('[data-ad-pay]').forEach(btn => {
        btn.onclick = async () => {
          const id = btn.dataset.adPay;
          const ad = rows.find(r => r.id === id);
          const prev = metaMap.get(id) || {};
          const nextPaid = !prev.is_paid;
          btn.disabled = true;
          try {
            const ok = await upsertMeta(id, {
              is_paid: nextPaid,
              paid_at: nextPaid ? (prev.paid_at || hkNowParts().date) : null,
              admin_note: prev.admin_note || ad?.admin_note || '',
            });
            notify(ok ? (nextPaid ? '已標記為「已收款」' : '已改回「未收款」') : '請先套用 V1.8 SQL 再記錄收款狀態');
            paint();
          } catch (err) {
            notify('更新收款狀態失敗：' + (err.message || err));
            btn.disabled = false;
          }
        };
      });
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
