/* ============================================================
 * lib/ai-identify.js — V1.8 記錄魚獲內嵌 AI 自動認魚（Beta）
 *
 * 設計原則：
 *   1. 非阻塞：影完／揀完魚相即刻出預覽，背景跑 AI（2–4 秒），絕不卡住手動揀魚或送出
 *   2. 保護手動選擇：若用戶喺 AI 回傳前已手動選魚，唔會覆蓋用戶選擇
 *   3. 劇毒魚安全秒警：毒棘／劇毒彈紅色警告視窗＋iOS Haptics 震動；食安風險顯示橙色提示條
 *   4. 合規解鎖：每日免費 5 次，用完後仍可免費手動揀魚，或透過「瀏覽商戶精選 5 秒」／「貢獻 1 張舊相」解鎖 +2（每日 1 次）
 *   5. 雙軌訓練收集：已開啟 ai_training_consent 之用戶提交魚獲後，自動把確認魚相存入 ai-fish-samples (source='trip_auto')
 * ============================================================ */
(function () {
  'use strict';

  const AUTO_PREF_KEY = 'hk_ai_identify_auto_v1';
  const CONSENT_NUDGE_KEY = 'hk_ai_identify_consent_nudge_v1';
  const AI_MAX_EDGE = 1024;
  const AI_JPEG_QUALITY = 0.82;
  const CLIENT_TIMEOUT_MS = 22000;
  const MERCHANT_BROWSE_SECONDS = 5;

  let ctx = null;
  let quotaCache = null;
  let quotaFetching = null;
  let requestSeq = 0;
  let lastAutoAppliedName = null;

  let session = {
    seq: 0,
    status: 'idle', // idle | loading | result | not_fish | user_limit | global_limit | disabled | error
    logId: null,
    result: null,
    appliedSpecies: null,
    userPickedManually: false,
    lastFile: null,
    errorMsg: ''
  };

  function esc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function isAutoEnabled() {
    try {
      const v = localStorage.getItem(AUTO_PREF_KEY);
      return v === null ? true : v === '1';
    } catch (_) {
      return true;
    }
  }

  function setAutoEnabled(on) {
    try { localStorage.setItem(AUTO_PREF_KEY, on ? '1' : '0'); } catch (_) {}
  }

  function nudgeKey(uid) {
    return CONSENT_NUDGE_KEY + ':' + String(uid || 'anon');
  }

  function hasNudgedConsent(uid) {
    try { return localStorage.getItem(nudgeKey(uid)) === '1'; } catch (_) { return false; }
  }

  function markNudgedConsent(uid) {
    try { localStorage.setItem(nudgeKey(uid), '1'); } catch (_) {}
  }

  function triggerHazardHaptic() {
    try {
      const haptics = window.Capacitor?.Plugins?.Haptics;
      if (haptics && typeof haptics.notification === 'function') {
        haptics.notification({ type: 'WARNING' }).catch(() => {});
        return;
      }
    } catch (_) {}
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate([120, 60, 120]);
      }
    } catch (_) {}
  }

  function triggerLightHaptic() {
    try {
      const haptics = window.Capacitor?.Plugins?.Haptics;
      if (haptics && typeof haptics.impact === 'function') {
        haptics.impact({ style: 'LIGHT' }).catch(() => {});
      }
    } catch (_) {}
  }

  function openExternalLink(event, href) {
    if (!href || !/^https:\/\//i.test(href)) return;
    try {
      const cap = window.Capacitor;
      const browser = cap && cap.Plugins && cap.Plugins.Browser;
      if (cap && typeof cap.isNativePlatform === 'function' && cap.isNativePlatform() && browser && typeof browser.open === 'function') {
        if (event) event.preventDefault();
        browser.open({ url: href }).catch(() => { window.open(href, '_blank', 'noopener,noreferrer'); });
      }
    } catch (_) {}
  }

  function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const s = String(reader.result || '');
        const idx = s.indexOf(',');
        resolve(idx >= 0 ? s.slice(idx + 1) : s);
      };
      reader.onerror = () => reject(new Error('READ_BLOB_FAILED'));
      reader.readAsDataURL(blob);
    });
  }

  function safeSlug(str) {
    let h = 0;
    for (let i = 0; i < str.length; i++) h = ((h << 5) - h + str.charCodeAt(i)) | 0;
    return 'sp_' + Math.abs(h).toString(36);
  }

  async function refreshQuota(force = false) {
    if (!ctx?.sb || !ctx?.getUser?.()) {
      quotaCache = null;
      return null;
    }
    if (!force && quotaCache) return quotaCache;
    if (!force && quotaFetching) return quotaFetching;
    quotaFetching = (async () => {
      try {
        const { data, error } = await ctx.sb.rpc('ai_identify_quota_status');
        if (!error && data && typeof data === 'object') {
          quotaCache = data;
          paintBar();
          return quotaCache;
        }
      } catch (_) {}
      return quotaCache;
    })().finally(() => { quotaFetching = null; });
    return quotaFetching;
  }

  function resetSession() {
    requestSeq++;
    session = {
      seq: requestSeq,
      status: 'idle',
      logId: null,
      result: null,
      appliedSpecies: null,
      userPickedManually: false,
      lastFile: null,
      errorMsg: ''
    };
    paintBar();
  }

  function notifyManualSpeciesPick() {
    session.userPickedManually = true;
    lastAutoAppliedName = null;
    paintBar();
  }

  function confidenceLabel(candOrLevel, pctArg) {
    const isObj = candOrLevel && typeof candOrLevel === 'object';
    const level = isObj ? candOrLevel.confidence : candOrLevel;
    const rawPct = Number(isObj ? candOrLevel.confidence_pct : pctArg);
    const pct = Number.isFinite(rawPct) && rawPct > 0
      ? Math.max(1, Math.min(99, Math.round(rawPct)))
      : (level === 'high' ? 92 : (level === 'low' ? 48 : 74));
    const cls = pct >= 85 ? 'is-high' : (pct < 60 ? 'is-low' : 'is-med');
    return { text: `${pct}%`, pct, cls };
  }

  function applyCandidate(candidate) {
    if (!candidate || !ctx) return;
    const list = typeof ctx.getSpecies === 'function' ? ctx.getSpecies() : [];
    if (candidate.in_catalog) {
      const idx = list.findIndex(f => f && !f.custom && f.name === candidate.species_name);
      if (idx >= 0) {
        session.appliedSpecies = candidate.species_name;
        lastAutoAppliedName = candidate.species_name;
        ctx.applySpeciesIndex?.(idx, '');
        paintBar();
        return;
      }
    }
    // 61 種以外：自動揀「其他」並填入 AI 估計魚種名
    const otherIdx = list.findIndex(f => f && f.custom);
    if (otherIdx >= 0) {
      session.appliedSpecies = candidate.species_name;
      lastAutoAppliedName = candidate.species_name;
      ctx.applySpeciesIndex?.(otherIdx, candidate.species_name);
      paintBar();
    }
  }

  function getOrCreateDialog(id, label) {
    let dlg = document.getElementById(id);
    if (!dlg) {
      dlg = document.createElement('dialog');
      dlg.id = id;
      dlg.className = 'ui-glass-card com-dialog ai-id-dialog';
      dlg.setAttribute('aria-label', label);
      document.body.appendChild(dlg);
    }
    return dlg;
  }

  function hasCatalogFish(name) {
    if (!name || !ctx || typeof ctx.getSpecies !== 'function') return false;
    return ctx.getSpecies().some(f => f && !f.custom && f.name === name);
  }

  function catalogCount() {
    if (ctx && typeof ctx.getSpecies === 'function') {
      const n = ctx.getSpecies().filter(f => f && !f.custom).length;
      if (n > 0) return n;
    }
    return 62;
  }

  function showToxicDialog(result) {
    if (!result || result.hazard_level !== 'toxic') return;
    triggerHazardHaptic();
    const dlg = getOrCreateDialog('ai-toxic-alert-dialog', '劇毒魚類安全警告');
    const species = result.hazard_species || result.candidates?.[0]?.species_name || '疑似有毒魚類';
    const label = result.hazard_label || '毒棘／劇毒風險';
    const advice = result.hazard_advice || '切勿徒手捉魚，建議使用夾魚鉗或剪線處理！';
    const canOpenAtlas = typeof ctx?.openFishAtlas === 'function' && hasCatalogFish(species);

    dlg.innerHTML = `<div class="ai-toxic-sheet" role="alertdialog" aria-labelledby="ai-toxic-title">
      <div class="ai-toxic-head">
        <div>
          <span class="ai-toxic-eyebrow">安全警告 · 切勿徒手觸碰</span>
          <h2 id="ai-toxic-title">疑似「${esc(species)}」（${esc(label)}）</h2>
        </div>
      </div>
      <div class="ai-toxic-body">
        <p class="ai-toxic-advice">${esc(advice)}</p>
        ${canOpenAtlas ? `<button type="button" class="ai-toxic-atlas-btn" data-ai-open-atlas="${esc(species)}">📖 查看「${esc(species)}」魚類百科</button>` : ''}
        <p class="ai-toxic-disclaimer">AI 辨識（測試版）僅供參考，如無法確定魚種，切勿徒手觸碰或食用。</p>
      </div>
      <div class="ai-toxic-actions">
        <button type="button" class="btn ai-toxic-ok">我知道了（會小心處理）</button>
      </div>
    </div>`;

    const atlasBtn = dlg.querySelector('[data-ai-open-atlas]');
    if (atlasBtn) {
      atlasBtn.onclick = () => {
        const sp = atlasBtn.dataset.aiOpenAtlas;
        dlg.close();
        ctx.openFishAtlas(sp);
      };
    }
    dlg.querySelector('.ai-toxic-ok').onclick = () => dlg.close();
    if (!dlg.open) dlg.showModal();
  }

  function maybeNudgeConsent() {
    const user = ctx?.getUser?.();
    if (!user?.id || !ctx?.getAiConsent || !ctx?.setAiConsent) return Promise.resolve();
    const currentConsent = ctx.getAiConsent();
    if (currentConsent === true || hasNudgedConsent(user.id)) return Promise.resolve();

    markNudgedConsent(user.id);
    return new Promise(resolve => {
      const dlg = getOrCreateDialog('ai-consent-nudge-dialog', '協助改善香港認魚 AI');
      dlg.innerHTML = `<div class="ai-nudge-sheet">
        <div class="ai-nudge-head">
          <span class="ai-nudge-badge">✨ 釣港 AI 認魚（測試版）</span>
          <h2>順手幫釣港越認越準？</h2>
        </div>
        <div class="ai-nudge-body">
          <p>開啟「AI 訓練授權」後，當你提交魚獲並確認魚種時，系統會<strong>自動移除 GPS 定位資料</strong>，將確認過嘅魚相匿名加入香港魚類訓練庫（<strong>絕不公開</strong>），亦會計入首頁 3,000 張共建進度。</p>
          <p class="ai-nudge-sub">你可隨時喺右上角「設定」更改，唔開啟亦完全唔影響免費使用每日 5 次 AI 認魚。</p>
        </div>
        <div class="ai-nudge-actions">
          <button type="button" class="btn btn-primary" id="ai-nudge-yes">開啟授權並繼續認魚</button>
          <button type="button" class="btn btn-outline" id="ai-nudge-skip">暫時唔開，繼續認魚</button>
        </div>
      </div>`;

      const finish = () => { if (dlg.open) dlg.close(); resolve(); };
      dlg.querySelector('#ai-nudge-yes').onclick = async () => {
        const btn = dlg.querySelector('#ai-nudge-yes');
        btn.disabled = true;
        btn.textContent = '儲存中…';
        try { await ctx.setAiConsent(true); } catch (_) {}
        finish();
      };
      dlg.querySelector('#ai-nudge-skip').onclick = finish;
      dlg.oncancel = finish;
      if (!dlg.open) dlg.showModal();
    });
  }

  async function openBonusModal() {
    if (!ctx?.getUser?.()) {
      ctx?.toast?.('請先登入帳戶');
      return;
    }
    const q = await refreshQuota(true);
    const rawUnlockAmt = Number(q?.bonus_unlock_amount ?? 2);
    if (rawUnlockAmt <= 0) {
      ctx?.toast?.('今日免費額度已用完，聽日 00:00 自動重置！');
      return;
    }
    if (q?.bonus_claimed) {
      ctx?.toast?.('今日已經領取過加碼額度，聽日 00:00 重置！');
      return;
    }
    const unlockAmt = rawUnlockAmt;
    const baseLimit = Number(q?.daily_limit) || 5;
    const dlg = getOrCreateDialog('ai-bonus-dialog', '免費拎多 AI 認魚次數');

    dlg.innerHTML = `<div class="ai-bonus-sheet">
      <div class="ai-bonus-head">
        <h2>免費拎多 +${unlockAmt} 次</h2>
        <button type="button" class="ai-col-close" data-close aria-label="關閉">關閉</button>
      </div>
      <div class="ai-bonus-body">
        <p class="ai-bonus-intro">今日 ${baseLimit} 次 AI 認魚已用完，揀以下任一方式即送 <strong>+${unlockAmt} 次</strong>（每日限領 1 次）。</p>
        <button type="button" class="ai-bonus-opt is-wa" id="ai-bonus-opt-wa">
          <span class="ai-bonus-opt-icon" aria-hidden="true">💬</span>
          <span class="ai-bonus-opt-text">
            <strong>分享釣港 AI 認魚到 WhatsApp</strong>
            <small>介紹畀釣友試玩，分享後即刻 +${unlockAmt} 次</small>
          </span>
          <span aria-hidden="true">›</span>
        </button>
        <button type="button" class="ai-bonus-opt" id="ai-bonus-opt-sample">
          <span class="ai-bonus-opt-icon" aria-hidden="true">📸</span>
          <span class="ai-bonus-opt-text">
            <strong>貢獻 1 張魚相幫 AI 訓練</strong>
            <small>舊相都得，提交成功自動 +${unlockAmt} 次</small>
          </span>
          <span aria-hidden="true">›</span>
        </button>
      </div>
    </div>`;

    dlg.querySelectorAll('[data-close]').forEach(b => { b.onclick = () => dlg.close(); });
    const waBtn = dlg.querySelector('#ai-bonus-opt-wa');
    if (waBtn) {
      waBtn.onclick = async () => {
        const msg = '介紹個香港釣魚神器「釣港 FishPort」畀你！影張相 3 秒 AI 幫你認出 62 種香港海魚（仲有劇毒魚警告），每日免費 5 次＋30 個香港公開釣點地圖：\nhttps://fishporthk.app/?src=ai_wa';
        window.trackEntryClick?.('ai_share_wa_bonus');
        if (typeof window.openWhatsAppShareUrl === 'function') {
          window.openWhatsAppShareUrl(msg, '釣港 AI 認魚');
        } else {
          window.open('https://api.whatsapp.com/send?text=' + encodeURIComponent(msg), '_blank', 'noopener');
        }
        dlg.close();
        const added = await claimShareBonus();
        if (added) {
          ctx?.toast?.(`多謝分享！已送你今日 +${added} 次 AI 認魚額度`);
        }
      };
    }
    const sampleBtn = dlg.querySelector('#ai-bonus-opt-sample');
    if (sampleBtn) {
      sampleBtn.onclick = () => {
        dlg.close();
        if (window.aiCollectorLib && typeof window.aiCollectorLib.open === 'function') {
          window.aiCollectorLib.open();
        } else {
          ctx?.toast?.('請返回首頁使用「共建香港專用 AI 認魚系統」上傳魚相');
        }
      };
    }

    if (!dlg.open) dlg.showModal();
  }

  async function onSampleContributed() {
    if (!ctx?.sb || !ctx?.getUser?.()) return false;
    try {
      const { data, error } = await ctx.sb.rpc('ai_identify_claim_bonus', { p_type: 'sample_upload' });
      if (!error && data) {
        if (data.quota) quotaCache = data.quota;
        if (session.status === 'user_limit' && Number(quotaCache?.remaining) > 0) {
          session.status = 'idle';
        }
        paintBar();
        if (data.claimed) {
          return Number(data.bonus_amount) || 2;
        }
      }
    } catch (_) {}
    return false;
  }

  async function claimShareBonus() {
    if (!ctx?.sb || !ctx?.getUser?.()) return false;
    try {
      const { data, error } = await ctx.sb.rpc('ai_identify_claim_bonus', { p_type: 'whatsapp_share' });
      if (!error && data) {
        if (data.quota) quotaCache = data.quota;
        if (session.status === 'user_limit' && Number(quotaCache?.remaining) > 0) {
          session.status = 'idle';
        }
        paintBar();
        if (data.claimed) {
          return Number(data.bonus_amount) || 2;
        }
      }
    } catch (_) {}
    return false;
  }

  async function runIdentify(file) {
    if (!file || !ctx?.sb || !ctx?.getUser?.()) return;
    if (!isAutoEnabled()) {
      session.lastFile = file;
      session.status = 'idle';
      paintBar();
      return;
    }

    // 首次使用未開 AI 授權時溫柔邀請（可跳過，唔阻擋認魚）
    await maybeNudgeConsent();

    const mySeq = ++requestSeq;
    session = {
      seq: mySeq,
      status: 'loading',
      logId: null,
      result: null,
      appliedSpecies: null,
      userPickedManually: session.userPickedManually && ctx.hasSelectedSpecies?.() === true,
      lastFile: file,
      errorMsg: ''
    };
    paintBar();

    try {
      const cleanBlob = typeof ctx.stripImageMeta === 'function'
        ? await ctx.stripImageMeta(file, { maxEdge: AI_MAX_EDGE, quality: AI_JPEG_QUALITY })
        : file;
      if (mySeq !== requestSeq) return;

      const base64 = await blobToBase64(cleanBlob);
      if (mySeq !== requestSeq) return;

      const { data: sessionData } = await ctx.sb.auth.getSession();
      const accessToken = sessionData?.session?.access_token;
      if (!accessToken) {
        session.status = 'error';
        session.errorMsg = '登入狀態已過期，請重新登入後再試。';
        paintBar();
        return;
      }

      const fnUrl = String(ctx.sbUrl || '').replace(/\/+$/, '') + '/functions/v1/ai-identify-fish';
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), CLIENT_TIMEOUT_MS);

      let res;
      let payload;
      try {
        res = await fetch(fnUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': 'Bearer ' + accessToken,
            'apikey': ctx.sbKey || ''
          },
          signal: controller.signal,
          body: JSON.stringify({
            image_base64: base64,
            mime_type: cleanBlob.type || 'image/jpeg'
          })
        });
        payload = await res.json().catch(() => ({}));
      } finally {
        clearTimeout(timer);
      }

      if (mySeq !== requestSeq) return;

      if (payload?.quota && typeof payload.quota === 'object') {
        quotaCache = Object.assign({}, quotaCache || {}, payload.quota);
      }

      if (!res.ok || !payload?.ok) {
        const code = String(payload?.error_code || '');
        if (code === 'AI_USER_LIMIT' || res.status === 429) {
          session.status = 'user_limit';
          if (quotaCache) quotaCache.remaining = 0;
        } else if (code === 'AI_GLOBAL_LIMIT') {
          session.status = 'global_limit';
          if (quotaCache) quotaCache.global_exhausted = true;
        } else if (code === 'AI_DISABLED' || code === 'AI_NOT_CONFIGURED') {
          session.status = 'disabled';
        } else {
          session.status = 'error';
          session.errorMsg = payload?.message || 'AI 暫時繁忙（未扣減額度），請直接手動揀魚。';
        }
        paintBar();
        return;
      }

      session.logId = payload.log_id || null;
      session.result = payload;

      if (!payload.is_fish_photo || !Array.isArray(payload.candidates) || !payload.candidates.length) {
        session.status = 'not_fish';
        paintBar();
        return;
      }

      session.status = 'result';
      const top = payload.candidates[0];

      // 只有用戶未親手揀魚時先自動預填／換相自動更新；絕不覆蓋用戶手動選擇
      if (!session.userPickedManually) {
        applyCandidate(top);
        triggerLightHaptic();
      } else {
        paintBar();
      }

      // 劇毒／毒棘類即刻彈高對比警告視窗（即使已手動揀魚仍會安全提醒）
      if (payload.hazard_level === 'toxic') {
        showToxicDialog(payload);
      }
    } catch (err) {
      if (mySeq !== requestSeq) return;
      session.status = 'error';
      session.errorMsg = err?.name === 'AbortError'
        ? '網絡較慢已超時（未扣減額度），請直接手動揀魚。'
        : '網絡連線異常（未扣減額度），請直接手動揀魚。';
      paintBar();
    }
  }

  function onCatchPhotoSelected(file) {
    if (!file || !ctx?.getUser?.()) return;
    if (ctx.isTutorial?.()) return;
    // 若上一張相係 AI 自動預填（即使中間撳過「換一張」清走 session），換新相時仍容許新辨識結果自動更新下方魚種
    const currentSelected = typeof ctx.getSelectedSpeciesName === 'function' ? ctx.getSelectedSpeciesName() : '';
    const wasAutoApplied = !session.userPickedManually && (
      Boolean(session.appliedSpecies) ||
      Boolean(lastAutoAppliedName && (!currentSelected || currentSelected === lastAutoAppliedName))
    );
    session.userPickedManually = !wasAutoApplied && ctx.hasSelectedSpecies?.() === true;
    session.lastFile = file;
    if (!isAutoEnabled()) {
      session.status = 'idle';
      paintBar();
      return;
    }
    runIdentify(file);
  }

  function onCatchPhotoCleared() {
    resetSession();
  }

  async function afterCatchSubmitted({ logId: explicitLogId, catchId, finalSpecies, isCustom, photoFile }) {
    if (!ctx?.sb || !ctx?.getUser?.()) return;
    const logId = explicitLogId !== undefined ? explicitLogId : session.logId;
    const user = ctx.getUser();
    const species = String(finalSpecies || '').trim();
    const isBuiltIn = Boolean(species) && !isCustom && species !== '待補魚種' && species !== '其他';
    const hasConsent = ctx.getAiConsent?.() === true;

    if (explicitLogId === undefined) {
      lastAutoAppliedName = null;
      resetSession();
    }

    let storagePath = null;
    let shouldSubmitTraining = false;
    let imageDhash = null;

    if (hasConsent && isBuiltIn && photoFile && user?.id) {
      try {
        const cleanBlob = typeof ctx.stripImageMeta === 'function'
          ? await ctx.stripImageMeta(photoFile, { maxEdge: AI_MAX_EDGE, quality: AI_JPEG_QUALITY })
          : photoFile;

        if (window.aiCollectorLib && typeof window.aiCollectorLib.computeImageDHash === 'function') {
          try {
            imageDhash = await window.aiCollectorLib.computeImageDHash(cleanBlob);
          } catch (_) {
            imageDhash = null;
          }
        }

        let isDuplicate = false;
        if (imageDhash) {
          try {
            const { data: dupRes, error: dupErr } = await ctx.sb.rpc('ai_fish_samples_check_duplicates', {
              p_hashes: [imageDhash]
            });
            if (!dupErr && Array.isArray(dupRes?.duplicate_indices) && dupRes.duplicate_indices.includes(0)) {
              isDuplicate = true;
            }
          } catch (_) {}
        }

        if (!isDuplicate) {
          const slug = safeSlug(species);
          const baseName = `trip_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
          const path = `${user.id}/${slug}/${baseName}.jpg`;
          const { error: upErr } = await ctx.sb.storage.from('ai-fish-samples').upload(path, cleanBlob, {
            cacheControl: '31536000',
            upsert: false,
            contentType: cleanBlob.type || 'image/jpeg'
          });
          if (!upErr) {
            storagePath = path;
            shouldSubmitTraining = true;
            if (typeof ctx.stripImageMeta === 'function') {
              ctx.stripImageMeta(cleanBlob, { maxEdge: 480, quality: 0.78, format: 'image/webp' })
                .then(thumb => {
                  const ext = thumb.type === 'image/webp' ? 'webp' : 'jpg';
                  return ctx.sb.storage.from('ai-fish-samples').upload(`${user.id}/thumbs/${slug}/${baseName}.${ext}`, thumb, {
                    cacheControl: '31536000',
                    upsert: true,
                    contentType: thumb.type || 'image/webp'
                  });
                })
                .catch(() => {});
            }
          }
        }
      } catch (_) {}
    }

    if (!logId && !shouldSubmitTraining) return;

    try {
      const rpcArgs = {
        p_log_id: logId || null,
        p_final_species: species || null,
        p_catch_id: catchId || null,
        p_storage_path: storagePath,
        p_submit_training: shouldSubmitTraining,
        p_image_dhash: imageDhash
      };
      let { data, error } = await ctx.sb.rpc('ai_identify_link_catch', rpcArgs);
      if (error && (String(error.code || '') === 'PGRST202' || String(error.message || '').toLowerCase().includes('could not find the function'))) {
        delete rpcArgs.p_image_dhash;
        ({ data } = await ctx.sb.rpc('ai_identify_link_catch', rpcArgs));
      }
      if (data?.sample_saved && window.aiCollectorLib) {
        window.aiCollectorLib.resetCache?.();
      }
    } catch (_) {}
  }

  function quotaBadgeText() {
    if (!ctx?.getUser?.()) return '登入後每日免費 5 次';
    if (!quotaCache) return '每日免費 5 次';
    if (quotaCache.is_admin) return '管理員無限';
    if (quotaCache.enabled === false) return '暫停服務';
    if (quotaCache.global_exhausted) return '今日全站額滿';
    const rem = Math.max(0, Number(quotaCache.remaining) || 0);
    const total = Math.max(1, Number(quotaCache.total_limit) || 5);
    return rem > 0 ? `今日剩 ${rem}/${total}` : `今日已用完 (${total}/${total})`;
  }

  function paintBar() {
    const host = document.getElementById('ai-identify-bar');
    if (!host || !host.isConnected) return;
    if (!ctx?.getUser?.() || ctx.isTutorial?.()) {
      host.innerHTML = '';
      host.hidden = true;
      return;
    }

    host.hidden = false;
    const autoOn = isAutoEnabled();
    const q = quotaCache;
    const unlockAmt = Number(q?.bonus_unlock_amount ?? 2);
    const canUnlock = !q?.is_admin && !q?.bonus_claimed && unlockAmt > 0 && !q?.global_exhausted;

    let bodyHtml = '';

    if (!autoOn) {
      bodyHtml = `<p class="ai-id-note">已暫停自動認魚，拍照後可自行手動揀魚；隨時可重新開啟。</p>`;
    } else if (session.status === 'loading') {
      bodyHtml = `<div class="ai-id-loading" role="status" aria-live="polite">
        <span class="ai-id-spinner" aria-hidden="true"></span>
        <span>正在比對香港 ${catalogCount()} 種魚類特徵…（隨時可手動揀魚）</span>
      </div>`;
    } else if (session.status === 'result' && session.result) {
      const r = session.result;
      const cands = Array.isArray(r.candidates) ? r.candidates : [];
      const activeName = session.appliedSpecies || cands[0]?.species_name || '';
      const activeCand = cands.find(c => c.species_name === activeName) || cands[0];
      const conf = confidenceLabel(activeCand);

      const foodSpecies = r.hazard_species || activeName;
      const canOpenFoodAtlas = typeof ctx?.openFishAtlas === 'function' && hasCatalogFish(foodSpecies);
      const hazardHtml = r.hazard_level === 'toxic'
        ? `<div class="ai-id-hazard is-toxic" role="alert">
            <strong>⚠️ 劇毒／毒棘警告：${esc(r.hazard_species || activeName)}（${esc(r.hazard_label || '毒棘')}）</strong>
            <button type="button" class="ai-id-hazard-btn" data-ai-open-toxic>睇處理指引</button>
          </div>`
        : (r.hazard_level === 'food'
          ? `<div class="ai-id-hazard is-food" role="alert">
              <strong>⚠️ 食安提示（${esc(r.hazard_label || '食用風險')}）：</strong>${esc(r.hazard_advice || '')}
              ${canOpenFoodAtlas ? ` <button type="button" class="ai-food-atlas-btn" data-ai-open-atlas="${esc(foodSpecies)}">查看魚類百科 ›</button>` : ''}
            </div>`
          : '');

      const multiHtml = r.multiple_fish
        ? `<p class="ai-id-multi">多魚畫面，已識別最清晰一條（單條拍攝更準）。</p>`
        : '';

      const prefixText = session.userPickedManually && !session.appliedSpecies
        ? 'AI 參考：'
        : (activeCand?.in_catalog ? '已預填：' : `${catalogCount()} 種外，已預填「其他」：`);

      const chipsHtml = cands.length > 1
        ? `<div class="ai-id-chips" role="group" aria-label="其他候選魚種">
            <span class="ai-id-chips-lbl">其他可能：</span>
            ${cands.map((c, idx) => `<button type="button" class="ai-id-chip${c.species_name === activeName ? ' active' : ''}" data-ai-cand="${idx}">${esc(c.species_name)}${c.in_catalog ? '' : '（其他）'}</button>`).join('')}
          </div>`
        : '';

      bodyHtml = `${hazardHtml}
        <div class="ai-id-result">
          <div class="ai-id-result-top">
            <span class="ai-id-result-name">${esc(prefixText)}<strong>${esc(activeCand?.species_name || '')}</strong></span>
            <span class="ai-id-conf ${conf.cls}">${conf.text}</span>
          </div>
          ${activeCand?.reason_zh_hk ? `<p class="ai-id-reason">${esc(activeCand.reason_zh_hk)}</p>` : ''}
          ${multiHtml}
          ${chipsHtml}
          <p class="ai-id-disclaimer">測試版僅供參考，如未能確定切勿徒手觸碰或食用。</p>
        </div>`;
    } else if (session.status === 'not_fish') {
      bodyHtml = `<div class="ai-id-warn" role="status">
        <span>睇唔清楚魚身或非魚類相片，建議靠近影清楚再試，或直接喺下面手動揀魚。</span>
      </div>`;
    } else if (session.status === 'user_limit') {
      bodyHtml = `<div class="ai-id-limit" role="status">
        <p>今日免費 AI 認魚額度已用完，你可以繼續免費手動揀魚。</p>
        ${canUnlock ? `<button type="button" class="btn btn-primary ai-id-unlock-btn" id="ai-id-open-bonus">免費解鎖今日 +${unlockAmt} 次 ›</button>` : `<span class="ai-id-note">${unlockAmt > 0 ? '今日加碼已領取，聽日 00:00 重置。' : '免費額度聽日 00:00 自動重置。'}</span>`}
      </div>`;
    } else if (session.status === 'global_limit' || session.status === 'disabled') {
      bodyHtml = `<p class="ai-id-note">今日全港 AI 認魚體驗額已滿（聽日 00:00 重置），請繼續免費手動揀魚。</p>`;
    } else if (session.status === 'error') {
      bodyHtml = `<div class="ai-id-err" role="status">
        <span>${esc(session.errorMsg || 'AI 暫時繁忙（未扣減額度），請直接手動揀魚。')}</span>
        ${session.lastFile ? `<button type="button" class="ai-id-retry-btn" id="ai-id-retry">重試</button>` : ''}
      </div>`;
    } else {
      const rem = q && !q.is_admin ? Math.max(0, Number(q.remaining) || 0) : null;
      if (rem === 0 && canUnlock) {
        bodyHtml = `<div class="ai-id-limit">
          <p>今日 5 次免費額度已用完（手動揀魚免費）。</p>
          <button type="button" class="btn btn-primary ai-id-unlock-btn" id="ai-id-open-bonus">免費解鎖今日 +${unlockAmt} 次 ›</button>
        </div>`;
      } else {
        bodyHtml = `<p class="ai-id-note">影相或從相簿揀好魚相後，會自動幫你填魚種同檢查毒魚風險。</p>`;
      }
    }

    host.innerHTML = `<div class="ai-id-card ui-glass-card">
      <div class="ai-id-head">
        <div class="ai-id-title-wrap">
          <span class="ai-id-title">AI 自動認魚</span>
          <span class="ai-id-beta">測試版</span>
          <span class="ai-id-quota-pill">${esc(quotaBadgeText())}</span>
        </div>
        <button type="button" class="ai-id-toggle${autoOn ? ' is-on' : ''}" id="ai-id-toggle" role="switch" aria-checked="${autoOn ? 'true' : 'false'}" aria-label="開啟或暫停 AI 自動認魚">
          <span class="ai-id-toggle-thumb" aria-hidden="true"></span>
          <span class="ai-id-toggle-txt">${autoOn ? '開' : '關'}</span>
        </button>
      </div>
      <div class="ai-id-body">${bodyHtml}</div>
    </div>`;

    const toggleBtn = host.querySelector('#ai-id-toggle');
    if (toggleBtn) {
      toggleBtn.onclick = () => {
        const next = !isAutoEnabled();
        setAutoEnabled(next);
        if (next && session.lastFile && session.status === 'idle') {
          runIdentify(session.lastFile);
        } else {
          paintBar();
        }
      };
    }

    const bonusBtn = host.querySelector('#ai-id-open-bonus');
    if (bonusBtn) bonusBtn.onclick = () => openBonusModal();

    const retryBtn = host.querySelector('#ai-id-retry');
    if (retryBtn && session.lastFile) retryBtn.onclick = () => runIdentify(session.lastFile);

    const toxicBtn = host.querySelector('[data-ai-open-toxic]');
    if (toxicBtn && session.result) toxicBtn.onclick = () => showToxicDialog(session.result);

    host.querySelectorAll('[data-ai-ext]').forEach(a => {
      a.addEventListener('click', e => openExternalLink(e, a.dataset.aiExt));
    });

    host.querySelectorAll('[data-ai-open-atlas]').forEach(btn => {
      btn.onclick = () => {
        const sp = btn.dataset.aiOpenAtlas;
        if (sp && typeof ctx?.openFishAtlas === 'function') ctx.openFishAtlas(sp);
      };
    });

    host.querySelectorAll('[data-ai-cand]').forEach(btn => {
      btn.onclick = () => {
        const idx = Number(btn.dataset.aiCand);
        const cand = session.result?.candidates?.[idx];
        if (cand) {
          session.userPickedManually = false;
          applyCandidate(cand);
          if (cand.hazard === 'toxic') {
            showToxicDialog({
              hazard_level: 'toxic',
              hazard_species: cand.species_name,
              hazard_label: cand.hazard_label,
              hazard_advice: cand.hazard_advice,
              hazard_source: cand.hazard_source,
              candidates: [cand]
            });
          }
        }
      };
    });
  }

  async function identifyStandaloneFile(file) {
    if (!file || !ctx?.sb || !ctx?.getUser?.()) {
      return { ok: false, status: 'auth_required', errorMsg: '請先登入帳戶即可使用 AI 即時認魚。' };
    }
    try {
      const cleanBlob = typeof ctx.stripImageMeta === 'function'
        ? await ctx.stripImageMeta(file, { maxEdge: AI_MAX_EDGE, quality: AI_JPEG_QUALITY })
        : file;
      const base64 = await blobToBase64(cleanBlob);
      const { data: sessionData } = await ctx.sb.auth.getSession();
      const accessToken = sessionData?.session?.access_token;
      if (!accessToken) {
        return { ok: false, status: 'error', errorMsg: '登入狀態已過期，請重新登入後再試。' };
      }

      const fnUrl = String(ctx.sbUrl || '').replace(/\/+$/, '') + '/functions/v1/ai-identify-fish';
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), CLIENT_TIMEOUT_MS);
      let res;
      let payload;
      try {
        res = await fetch(fnUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': 'Bearer ' + accessToken,
            'apikey': ctx.sbKey || ''
          },
          signal: controller.signal,
          body: JSON.stringify({
            image_base64: base64,
            mime_type: cleanBlob.type || 'image/jpeg'
          })
        });
        payload = await res.json().catch(() => ({}));
      } finally {
        clearTimeout(timer);
      }

      if (payload?.quota && typeof payload.quota === 'object') {
        quotaCache = Object.assign({}, quotaCache || {}, payload.quota);
        paintBar();
      }

      if (!res.ok || !payload?.ok) {
        const code = String(payload?.error_code || '');
        if (code === 'AI_USER_LIMIT' || res.status === 429) {
          if (quotaCache) quotaCache.remaining = 0;
          paintBar();
          return { ok: false, status: 'user_limit', quota: quotaCache, errorMsg: '今日免費 AI 認魚額度已用完。' };
        }
        if (code === 'AI_GLOBAL_LIMIT') {
          if (quotaCache) quotaCache.global_exhausted = true;
          paintBar();
          return { ok: false, status: 'global_limit', quota: quotaCache, errorMsg: '今日全港 AI 認魚體驗額已滿，聽日 00:00 重置。' };
        }
        if (code === 'AI_DISABLED' || code === 'AI_NOT_CONFIGURED') {
          return { ok: false, status: 'disabled', quota: quotaCache, errorMsg: 'AI 認魚服務暫時維護中。' };
        }
        return { ok: false, status: 'error', quota: quotaCache, errorMsg: payload?.message || 'AI 暫時繁忙（未扣減額度），請稍後重試。' };
      }

      if (!payload.is_fish_photo || !Array.isArray(payload.candidates) || !payload.candidates.length) {
        return { ok: true, status: 'not_fish', logId: payload.log_id || null, result: payload, quota: quotaCache, cleanBlob };
      }

      triggerLightHaptic();
      if (payload.hazard_level === 'toxic') {
        showToxicDialog(payload);
      }
      return { ok: true, status: 'result', logId: payload.log_id || null, result: payload, quota: quotaCache, cleanBlob };
    } catch (err) {
      return {
        ok: false,
        status: 'error',
        quota: quotaCache,
        errorMsg: err?.name === 'AbortError'
          ? '網絡較慢已超時（未扣減額度），請重試。'
          : '網絡連線異常（未扣減額度），請檢查網絡後重試。'
      };
    }
  }

  function adoptExternalResult({ file, logId, result, candidate } = {}) {
    if (!result) return;
    requestSeq++;
    const cands = Array.isArray(result.candidates) ? result.candidates : [];
    const target = candidate || cands[0] || null;
    session = {
      seq: requestSeq,
      status: 'result',
      logId: logId || result.log_id || null,
      result,
      appliedSpecies: target?.species_name || null,
      userPickedManually: false,
      lastFile: file || null,
      errorMsg: ''
    };
    if (target) {
      applyCandidate(target);
    } else {
      paintBar();
    }
  }

  async function donateStandaloneSample({ file, cleanBlob: preClean, species, logId } = {}) {
    const user = ctx?.getUser?.();
    if (!ctx?.sb || !user?.id) return { ok: false, reason: 'auth_required' };
    const cleanSpecies = String(species || '').trim();
    const submitSpecies = cleanSpecies && hasCatalogFish(cleanSpecies) ? cleanSpecies : '待分類';
    try {
      const cleanBlob = preClean || (typeof ctx.stripImageMeta === 'function'
        ? await ctx.stripImageMeta(file, { maxEdge: AI_MAX_EDGE, quality: AI_JPEG_QUALITY })
        : file);
      if (!cleanBlob) return { ok: false, reason: 'no_file' };

      let imageDhash = null;
      if (window.aiCollectorLib && typeof window.aiCollectorLib.computeImageDHash === 'function') {
        try { imageDhash = await window.aiCollectorLib.computeImageDHash(cleanBlob); } catch (_) {}
      }

      if (imageDhash) {
        try {
          const { data: dupRes, error: dupErr } = await ctx.sb.rpc('ai_fish_samples_check_duplicates', {
            p_hashes: [imageDhash]
          });
          if (!dupErr && Array.isArray(dupRes?.duplicate_indices) && dupRes.duplicate_indices.includes(0)) {
            return { ok: true, duplicate: true };
          }
        } catch (_) {}
      }

      const slug = safeSlug(submitSpecies);
      const baseName = `qs_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const path = `${user.id}/${slug}/${baseName}.jpg`;
      const { error: upErr } = await ctx.sb.storage.from('ai-fish-samples').upload(path, cleanBlob, {
        cacheControl: '31536000',
        upsert: false,
        contentType: cleanBlob.type || 'image/jpeg'
      });
      if (upErr) throw upErr;

      if (typeof ctx.stripImageMeta === 'function') {
        ctx.stripImageMeta(cleanBlob, { maxEdge: 480, quality: 0.78, format: 'image/webp' })
          .then(thumb => {
            const ext = thumb.type === 'image/webp' ? 'webp' : 'jpg';
            return ctx.sb.storage.from('ai-fish-samples').upload(`${user.id}/thumbs/${slug}/${baseName}.${ext}`, thumb, {
              cacheControl: '31536000', upsert: true, contentType: thumb.type || 'image/webp'
            });
          })
          .catch(() => {});
      }

      let { data: res, error: rpcErr } = await ctx.sb.rpc('ai_fish_samples_submit_v2', {
        p_species: submitSpecies,
        p_paths: [path],
        p_hashes: [imageDhash || '']
      });
      if (rpcErr && (String(rpcErr.code || '') === 'PGRST202' || String(rpcErr.message || '').toLowerCase().includes('could not find the function'))) {
        ({ data: res, error: rpcErr } = await ctx.sb.rpc('ai_fish_samples_submit', {
          p_species: submitSpecies,
          p_paths: [path]
        }));
      }
      if (rpcErr) {
        const msg = String(rpcErr.message || '');
        if (msg.includes('AI_SAMPLE_DUPLICATE')) return { ok: true, duplicate: true };
        throw rpcErr;
      }

      if (logId && cleanSpecies) {
        ctx.sb.rpc('ai_identify_link_catch', {
          p_log_id: logId,
          p_final_species: cleanSpecies,
          p_catch_id: null,
          p_storage_path: null,
          p_submit_training: false
        }).then(() => {}, () => {});
      }

      if (window.aiCollectorLib) {
        window.aiCollectorLib.resetCache?.();
        window.aiCollectorLib.hydrateHomeCard?.(document.getElementById('view-home'));
      }
      const bonusAdded = await onSampleContributed();
      return { ok: true, duplicate: false, bonusAdded, totalCount: Number(res?.total_count) || null };
    } catch (err) {
      return { ok: false, reason: 'error', message: err?.message || '上傳失敗，請稍後再試' };
    }
  }

  function mountIntoRecordView() {
    paintBar();
    if (ctx?.getUser?.()) {
      refreshQuota(false);
    }
  }

  window.aiIdentifyLib = {
    init(options) {
      ctx = options || null;
      quotaCache = null;
      lastAutoAppliedName = null;
      resetSession();
    },
    mountIntoRecordView,
    onCatchPhotoSelected,
    onCatchPhotoCleared,
    notifyManualSpeciesPick,
    afterCatchSubmitted,
    onSampleContributed,
    claimShareBonus,
    openBonusModal,
    refreshQuota,
    resetSession,
    identifyStandaloneFile,
    adoptExternalResult,
    donateStandaloneSample,
    showToxicDialog,
    hasCatalogFish,
    catalogCount,
    quotaBadgeText,
    getState() { return { session: Object.assign({}, session), quota: quotaCache, autoEnabled: isAutoEnabled() }; }
  };
})();
