/* ============================================================
 * lib/ai-quick-scan.js — V1.9 首頁「AI 即時認魚」獨立體驗與引流記錄
 *
 * 流程：
 *   1. 首頁 Hero 右掣一按即開（未登入引導免費登入；已登入顯示今日剩餘次數＋影相／相簿）
 *   2. 影相／揀相後即場壓縮去 EXIF 並透過 aiIdentifyLib.identifyStandaloneFile 辨識
 *   3. 結果卡顯示 Top 1-3 候選魚種、辨識理由、劇毒／食安警示、百科入口
 *   4. 主掣「記錄呢條魚」無縫帶入快速記錄（或進行中行程），零重複 call AI、零重複扣次數
 *   5. 底部附輕量「結果準確？順手捐呢張相幫 AI 訓練」，唔記錄都可自願幫手儲樣本
 * ============================================================ */
(function () {
  'use strict';

  let ctx = null;
  let scanSeq = 0;
  let previewUrl = '';
  let state = {
    step: 'pick', // pick | loading | result | not_fish | user_limit | global_limit | disabled | error
    file: null,
    ageSec: 999999,
    cleanBlob: null,
    logId: null,
    result: null,
    selectedIdx: 0,
    donated: false,
    donating: false,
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

  function revokePreview() {
    if (previewUrl) {
      try { URL.revokeObjectURL(previewUrl); } catch (_) {}
      previewUrl = '';
    }
  }

  function resetState() {
    scanSeq++;
    revokePreview();
    state = {
      step: 'pick',
      file: null,
      ageSec: 999999,
      cleanBlob: null,
      logId: null,
      result: null,
      selectedIdx: 0,
      donated: false,
      donating: false,
      errorMsg: ''
    };
  }

  let suppressClosePush = false;

  function getDialog() {
    let dlg = document.getElementById('ai-quick-scan-dialog');
    if (!dlg) {
      dlg = document.createElement('dialog');
      dlg.id = 'ai-quick-scan-dialog';
      dlg.className = 'ui-glass-card com-dialog ai-qs-dialog';
      dlg.setAttribute('aria-label', 'AI 即時認魚');
      dlg.addEventListener('click', e => {
        if (e.target === dlg) dlg.close();
      });
      dlg.addEventListener('close', () => {
        const hadResult = state.step === 'result';
        const skipPush = suppressClosePush;
        suppressClosePush = false;
        resetState();
        if (hadResult && !skipPush) {
          setTimeout(() => window.pushLib?.promptIfEligible?.('ai_scan'), 450);
        }
      });
      document.body.appendChild(dlg);
    }
    return dlg;
  }

  function confidenceMeta(candOrLevel) {
    const isObj = candOrLevel && typeof candOrLevel === 'object';
    const level = isObj ? candOrLevel.confidence : candOrLevel;
    const rawPct = Number(isObj ? candOrLevel.confidence_pct : NaN);
    const pct = Number.isFinite(rawPct) && rawPct > 0
      ? Math.max(1, Math.min(99, Math.round(rawPct)))
      : (level === 'high' ? 92 : (level === 'low' ? 48 : 74));
    const cls = pct >= 85 ? 'is-high' : (pct < 60 ? 'is-low' : 'is-med');
    return { text: `${pct}%`, pct, cls };
  }

  async function pickNativeAlbumPhoto() {
    const cap = window.Capacitor;
    const camera = cap?.Plugins?.Camera;
    if (!cap || typeof cap.isNativePlatform !== 'function' || !cap.isNativePlatform() || !camera?.getPhoto) {
      return null;
    }
    try {
      const photo = await camera.getPhoto({
        quality: 90,
        resultType: 'uri',
        source: 'PHOTOS',
        correctOrientation: true
      });
      if (!photo?.webPath) return false;
      const resp = await fetch(photo.webPath);
      const blob = await resp.blob();
      const ext = (photo.format || 'jpeg').toLowerCase();
      const file = new File([blob], `quick_scan_${Date.now()}.${ext}`, { type: blob.type || 'image/jpeg' });
      return { file, ageSec: 999999 };
    } catch (err) {
      const msg = String(err?.message || '').toLowerCase();
      if (msg.includes('cancel') || msg.includes('dismiss')) return false;
      return null;
    }
  }

  function openFileInput(capture) {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    if (capture) input.setAttribute('capture', 'environment');
    input.style.display = 'none';
    document.body.appendChild(input);
    input.onchange = () => {
      const file = input.files && input.files[0];
      input.remove();
      if (!file) return;
      const ageSec = file.lastModified ? Math.max(0, Math.round((Date.now() - file.lastModified) / 1000)) : 999999;
      startScan(file, ageSec);
    };
    input.click();
    setTimeout(() => { if (input.isConnected && !input.files?.length) input.remove(); }, 60000);
  }

  async function handleAlbumPick() {
    if (typeof window.hkfPickAlbumPhotos === 'function') {
      const picked = await window.hkfPickAlbumPhotos({ multiple: false, limit: 1 });
      if (picked !== undefined) {
        const file = picked[0];
        if (!file) return;
        const ageSec = file._exifAgeSec != null ? file._exifAgeSec : 999999;
        startScan(file, ageSec);
        return;
      }
    }
    const nativePick = await pickNativeAlbumPhoto();
    if (nativePick === false) return; // user cancelled native picker
    if (nativePick && nativePick.file) {
      startScan(nativePick.file, nativePick.ageSec);
      return;
    }
    openFileInput(false);
  }

  async function startScan(file, ageSec = 999999) {
    if (!file || !window.aiIdentifyLib?.identifyStandaloneFile) return;
    const mySeq = ++scanSeq;
    revokePreview();
    try { previewUrl = URL.createObjectURL(file); } catch (_) { previewUrl = ''; }
    state = {
      step: 'loading',
      file,
      ageSec,
      cleanBlob: null,
      logId: null,
      result: null,
      selectedIdx: 0,
      donated: false,
      donating: false,
      errorMsg: ''
    };
    paintDialog();

    const out = await window.aiIdentifyLib.identifyStandaloneFile(file);
    if (mySeq !== scanSeq) return;
    state.cleanBlob = out.cleanBlob || null;
    state.logId = out.logId || null;
    state.result = out.result || null;
    state.errorMsg = out.errorMsg || '';
    state.selectedIdx = 0;

    if (out.status === 'result') state.step = 'result';
    else if (out.status === 'not_fish') state.step = 'not_fish';
    else if (out.status === 'user_limit') state.step = 'user_limit';
    else if (out.status === 'global_limit') state.step = 'global_limit';
    else if (out.status === 'disabled') state.step = 'disabled';
    else state.step = 'error';

    paintDialog();
  }

  function showGuestPrompt() {
    const dlg = getDialog();
    dlg.innerHTML = `<div class="ai-qs-sheet">
      <div class="ai-qs-head">
        <div class="ai-qs-title-row">
          <h2>AI 即時認魚</h2>
          <span class="ai-id-beta">測試版</span>
        </div>
        <button type="button" class="ai-col-close" data-qs-close aria-label="關閉">關閉</button>
      </div>
      <div class="ai-qs-guest">
        <p class="ai-qs-guest-lead">影相或從手機揀魚相，3 秒識別香港 <strong>${window.aiIdentifyLib?.catalogCount?.() || 62} 種</strong>常見海魚，並即時提示毒刺／食用安全風險。</p>
        <ul class="ai-qs-guest-list">
          <li>每日免費 <strong>5 次</strong> AI 辨識</li>
          <li>相片自動移除 GPS 定位資料，保障秘點私隱</li>
          <li>分析完可一鍵帶相片與魚種記錄魚獲</li>
        </ul>
        <div class="ai-qs-guest-actions">
          <button type="button" class="btn btn-primary" data-qs-login>免費登入即刻試玩</button>
          <button type="button" class="btn btn-outline" data-qs-close>先繼續逛釣港</button>
        </div>
      </div>
    </div>`;
    dlg.querySelectorAll('[data-qs-close]').forEach(b => { b.onclick = () => dlg.close(); });
    const loginBtn = dlg.querySelector('[data-qs-login]');
    if (loginBtn) {
      loginBtn.onclick = () => {
        dlg.close();
        ctx?.openLogin?.();
      };
    }
    if (!dlg.open) dlg.showModal();
  }

  async function handleLimitShareBonus() {
    const msg = '介紹個香港釣魚神器「釣港 FishPort」畀你！影張相 3 秒 AI 幫你認出 62 種香港海魚（仲有劇毒魚警告），每日免費 5 次＋30 個香港公開釣點地圖：\nhttps://fishporthk.app/?src=ai_wa';
    window.trackEntryClick?.('ai_share_wa_bonus');
    if (typeof window.openWhatsAppShareUrl === 'function') {
      window.openWhatsAppShareUrl(msg, '釣港 AI 認魚');
    } else {
      window.open('https://api.whatsapp.com/send?text=' + encodeURIComponent(msg), '_blank', 'noopener');
    }
    const added = await window.aiIdentifyLib?.claimShareBonus?.();
    if (added) {
      ctx?.toast?.(`多謝分享！已送你今日 +${added} 次 AI 認魚額度`);
      if (state.step === 'user_limit') state.step = 'pick';
      paintDialog();
    } else {
      await window.aiIdentifyLib?.refreshQuota?.(true);
      paintDialog();
    }
  }

  function paintDialog() {
    const dlg = getDialog();
    const aiState = window.aiIdentifyLib?.getState?.() || {};
    const q = aiState.quota;
    const quotaText = window.aiIdentifyLib?.quotaBadgeText?.() || '每日免費 5 次';
    const unlockAmt = Number(q?.bonus_unlock_amount ?? 2);
    const canUnlock = !q?.is_admin && !q?.bonus_claimed && unlockAmt > 0 && !q?.global_exhausted;
    const remZero = q && !q.is_admin && Number(q.remaining) <= 0;
    const catalogN = window.aiIdentifyLib?.catalogCount?.() || 62;
    const activeTrip = !!ctx?.hasActiveTrip?.();

    let body = '';

    if (state.step === 'pick') {
      if (remZero && !q?.global_exhausted) {
        body = `<div class="ai-qs-limit">
          <p>今日免費 AI 認魚次數已用完（聽日 00:00 重置）。</p>
          ${canUnlock
            ? `<button type="button" class="btn btn-primary ai-qs-wa-btn" data-qs-share-bonus>分享釣港 AI 認魚到 WhatsApp（+${unlockAmt} 次）</button>
               <button type="button" class="btn btn-outline" data-qs-bonus>貢獻 1 張舊魚相（+${unlockAmt} 次）</button>`
            : `<p class="ai-qs-sub">${unlockAmt > 0 ? '今日加碼額度已領取，你仍然可以免費手動記錄魚獲或翻查魚類百科。' : '你仍然可以隨時免費手動記錄魚獲或翻查 62 種魚類百科。'}</p>`}
          <button type="button" class="btn btn-outline" data-qs-go-record>直接手動記錄魚獲</button>
        </div>`;
      } else {
        body = `<div class="ai-qs-pick-grid">
          <button type="button" class="ai-qs-pick-btn is-primary" data-qs-camera>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/></svg>
            <strong>即場影相認魚</strong>
          </button>
          <button type="button" class="ai-qs-pick-btn" data-qs-album>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>
            <strong>手機舊相上載</strong>
          </button>
        </div>
        <button type="button" class="ai-qs-collector-link" data-qs-collector>想一次交多張舊魚相幫釣港訓練 AI？前往共建計劃 ›</button>`;
      }
    } else if (state.step === 'loading') {
      body = `<div class="ai-qs-preview-wrap">
        ${previewUrl ? `<img class="ai-qs-preview-img" src="${esc(previewUrl)}" alt="正在辨識的魚相">` : ''}
        <div class="ai-qs-scanning" role="status" aria-live="polite">
          <span class="ai-id-spinner" aria-hidden="true"></span>
          <span>正在比對香港 ${catalogN} 種魚類特徵…</span>
        </div>
      </div>`;
    } else if (state.step === 'result' && state.result) {
      const r = state.result;
      const cands = Array.isArray(r.candidates) ? r.candidates : [];
      const activeCand = cands[state.selectedIdx] || cands[0];
      const activeName = activeCand?.species_name || '';
      const conf = confidenceMeta(activeCand);
      const inCatalog = Boolean(activeCand?.in_catalog && window.aiIdentifyLib?.hasCatalogFish?.(activeName));

      const hazardHtml = r.hazard_level === 'toxic'
        ? `<div class="ai-id-hazard is-toxic" role="alert">
            <strong>⚠️ 劇毒／毒棘警告：${esc(r.hazard_species || activeName)}（${esc(r.hazard_label || '毒棘')}）</strong>
            <button type="button" class="ai-id-hazard-btn" data-qs-toxic>睇處理指引</button>
          </div>`
        : (r.hazard_level === 'food'
          ? `<div class="ai-id-hazard is-food" role="alert">
              <strong>⚠️ 食安提示（${esc(r.hazard_label || '食用風險')}）：</strong>${esc(r.hazard_advice || '')}
            </div>`
          : '');

      const chipsHtml = cands.length > 1
        ? `<div class="ai-id-chips" role="group" aria-label="其他可能魚種">
            <span class="ai-id-chips-lbl">其他可能：</span>
            ${cands.map((c, i) => `<button type="button" class="ai-id-chip${i === state.selectedIdx ? ' active' : ''}" data-qs-cand="${i}">${esc(c.species_name)}${c.in_catalog ? '' : '（其他）'}</button>`).join('')}
          </div>`
        : '';

      const shareLabel = canUnlock
        ? `分享鑑定卡到 WhatsApp（免費 +${unlockAmt} 次）`
        : '分享 AI 鑑定卡到 WhatsApp';

      const donateHtml = state.donated
        ? `<div class="ai-qs-donate-done">✓ 多謝你！相片已加入香港 AI 訓練庫</div>`
        : `<button type="button" class="ai-qs-donate-btn" data-qs-donate${state.donating ? ' disabled' : ''}>${state.donating ? '正在加入 AI 訓練庫…' : '提交照片幫助釣港訓練AI'}</button>`;

      body = `<div class="ai-qs-result-wrap">
        <div class="ai-qs-result-hero">
          ${previewUrl ? `<img class="ai-qs-thumb" src="${esc(previewUrl)}" alt="${esc(activeName)}">` : ''}
          <div class="ai-qs-result-meta">
            <div class="ai-qs-name-row">
              <strong class="ai-qs-species">${esc(activeName)}</strong>
              <span class="ai-id-conf ${conf.cls}">${conf.text}</span>
            </div>
            ${activeCand?.scientific_name ? `<div class="ai-qs-sci">${esc(activeCand.scientific_name)}</div>` : ''}
            ${activeCand?.reason_zh_hk ? `<p class="ai-qs-reason">${esc(activeCand.reason_zh_hk)}</p>` : ''}
          </div>
        </div>
        ${hazardHtml}
        ${r.multiple_fish ? `<p class="ai-id-multi">畫面有多條魚，已辨識最清晰一條（單條拍攝更準）。</p>` : ''}
        ${chipsHtml}
        <div class="ai-qs-cta-stack">
          <div class="ai-qs-sub-actions">
            ${inCatalog ? `<button type="button" class="btn btn-outline" data-qs-atlas="${esc(activeName)}">查看魚類百科</button>` : ''}
            <button type="button" class="btn btn-outline" data-qs-again>再認一條</button>
          </div>
          <button type="button" class="btn btn-primary ai-qs-record-btn" data-qs-record>
            <strong>${activeTrip ? '記錄到進行中行程' : '記錄呢條魚'}</strong>
          </button>
          <button type="button" class="ai-qs-wa-btn" data-qs-share-wa>${esc(shareLabel)}</button>
        </div>
        ${donateHtml}
        <p class="ai-id-disclaimer">AI 辨識（測試版）僅供參考，如未能確定切勿徒手觸碰或食用。</p>
      </div>`;
    } else if (state.step === 'not_fish') {
      body = `<div class="ai-qs-state-box">
        ${previewUrl ? `<img class="ai-qs-preview-img is-small" src="${esc(previewUrl)}" alt="相片預覽">` : ''}
        <p>睇唔清楚魚身或非魚類相片，建議靠近拍清楚魚頭與魚身再試。</p>
        <div class="ai-qs-sub-actions">
          <button type="button" class="btn btn-primary" data-qs-again>換一張再認</button>
          <button type="button" class="btn btn-outline" data-qs-close>關閉</button>
        </div>
      </div>`;
    } else if (state.step === 'user_limit') {
      body = `<div class="ai-qs-limit">
        <p>今日免費 AI 認魚額度已用完，你可以繼續免費手動記錄魚獲。</p>
        ${canUnlock
          ? `<button type="button" class="btn btn-primary ai-qs-wa-btn" data-qs-share-bonus>分享釣港 AI 認魚到 WhatsApp（+${unlockAmt} 次）</button>
             <button type="button" class="btn btn-outline" data-qs-bonus>貢獻 1 張舊相（+${unlockAmt} 次）</button>`
          : `<p class="ai-qs-sub">${unlockAmt > 0 ? '今日加碼已領取，聽日 00:00 重置。' : '免費額度聽日 00:00 自動重置。'}</p>`}
        <button type="button" class="btn btn-outline" data-qs-go-record>手動記錄魚獲</button>
      </div>`;
    } else {
      body = `<div class="ai-qs-state-box">
        <p>${esc(state.errorMsg || 'AI 暫時繁忙（未扣減額度），請稍後再試。')}</p>
        <div class="ai-qs-sub-actions">
          ${state.file ? `<button type="button" class="btn btn-primary" data-qs-retry>重試</button>` : ''}
          <button type="button" class="btn btn-outline" data-qs-again>重新揀相</button>
        </div>
      </div>`;
    }

    dlg.innerHTML = `<div class="ai-qs-sheet">
      <div class="ai-qs-head">
        <div class="ai-qs-title-row">
          <h2>AI 即時認魚</h2>
          <span class="ai-id-beta">測試版</span>
          <span class="ai-id-quota-pill">${esc(quotaText)}</span>
        </div>
        <button type="button" class="ai-col-close" data-qs-close aria-label="關閉">關閉</button>
      </div>
      <div class="ai-qs-body">${body}</div>
    </div>`;

    dlg.querySelectorAll('[data-qs-close]').forEach(b => { b.onclick = () => dlg.close(); });
    const camBtn = dlg.querySelector('[data-qs-camera]');
    if (camBtn) camBtn.onclick = () => openFileInput(true);
    const albBtn = dlg.querySelector('[data-qs-album]');
    if (albBtn) albBtn.onclick = () => handleAlbumPick();
    const colBtn = dlg.querySelector('[data-qs-collector]');
    if (colBtn) colBtn.onclick = () => {
      suppressClosePush = true;
      dlg.close();
      window.trackEntryClick?.('ai_from_home');
      window.aiCollectorLib?.open?.();
    };
    const shareBonusBtn = dlg.querySelector('[data-qs-share-bonus]');
    if (shareBonusBtn) shareBonusBtn.onclick = () => handleLimitShareBonus();
    const bonusBtn = dlg.querySelector('[data-qs-bonus]');
    if (bonusBtn) bonusBtn.onclick = () => {
      suppressClosePush = true;
      dlg.close();
      window.aiIdentifyLib?.openBonusModal?.();
    };
    const goRecBtn = dlg.querySelector('[data-qs-go-record]');
    if (goRecBtn) goRecBtn.onclick = () => {
      suppressClosePush = true;
      dlg.close();
      ctx?.openQuickRecordEmpty?.();
    };
    const againBtn = dlg.querySelector('[data-qs-again]');
    if (againBtn) againBtn.onclick = () => {
      resetState();
      paintDialog();
    };
    const retryBtn = dlg.querySelector('[data-qs-retry]');
    if (retryBtn && state.file) retryBtn.onclick = () => startScan(state.file, state.ageSec);
    const toxicBtn = dlg.querySelector('[data-qs-toxic]');
    if (toxicBtn && state.result) toxicBtn.onclick = () => window.aiIdentifyLib?.showToxicDialog?.(state.result);

    dlg.querySelectorAll('[data-qs-cand]').forEach(btn => {
      btn.onclick = () => {
        const idx = Number(btn.dataset.qsCand);
        const cand = state.result?.candidates?.[idx];
        if (!cand) return;
        state.selectedIdx = idx;
        paintDialog();
        if (cand.hazard === 'toxic') {
          window.aiIdentifyLib?.showToxicDialog?.({
            hazard_level: 'toxic',
            hazard_species: cand.species_name,
            hazard_label: cand.hazard_label,
            hazard_advice: cand.hazard_advice,
            candidates: [cand]
          });
        }
      };
    });

    const atlasBtn = dlg.querySelector('[data-qs-atlas]');
    if (atlasBtn) {
      atlasBtn.onclick = () => {
        const sp = atlasBtn.dataset.qsAtlas;
        if (sp) ctx?.openFishAtlas?.(sp);
      };
    }

    const shareWaBtn = dlg.querySelector('[data-qs-share-wa]');
    if (shareWaBtn) {
      shareWaBtn.onclick = async () => {
        const cands = Array.isArray(state.result?.candidates) ? state.result.candidates : [];
        const cand = cands[state.selectedIdx] || cands[0] || null;
        const conf = confidenceMeta(cand);
        shareWaBtn.disabled = true;
        const origText = shareWaBtn.textContent;
        shareWaBtn.textContent = '製作鑑定卡中…';
        try {
          window.trackEntryClick?.('ai_share_wa_poster');
          let shared = false;
          if (typeof window.shareAiIdentifyPoster === 'function') {
            shared = await window.shareAiIdentifyPoster({
              photoUrl: previewUrl,
              species: cand?.species_name || '',
              scientificName: cand?.scientific_name || '',
              confidenceText: conf.text,
              hazardLevel: state.result?.hazard_level || 'none',
              hazardLabel: state.result?.hazard_label || '',
              reason: cand?.reason_zh_hk || ''
            });
          } else {
            const msg = `我用釣港 AI 認出呢條係「${cand?.species_name || '香港海魚'}」！\nhttps://fishporthk.app/?src=ai_wa`;
            window.open('https://api.whatsapp.com/send?text=' + encodeURIComponent(msg), '_blank', 'noopener');
            shared = true;
          }
          if (shared && canUnlock) {
            const added = await window.aiIdentifyLib?.claimShareBonus?.();
            if (added) {
              ctx?.toast?.(`多謝分享鑑定卡！已送你今日 +${added} 次 AI 認魚額度`);
            }
          }
        } finally {
          if (dlg.open && state.step === 'result') {
            paintDialog();
          } else if (shareWaBtn.isConnected) {
            shareWaBtn.disabled = false;
            shareWaBtn.textContent = origText;
          }
        }
      };
    }

    const recordBtn = dlg.querySelector('[data-qs-record]');
    if (recordBtn) {
      recordBtn.onclick = () => {
        const cands = Array.isArray(state.result?.candidates) ? state.result.candidates : [];
        const cand = cands[state.selectedIdx] || cands[0] || null;
        const handoff = {
          file: state.file,
          ageSec: state.ageSec,
          logId: state.logId,
          result: state.result,
          candidate: cand
        };
        window.trackEntryClick?.('ai_home_to_record');
        suppressClosePush = true;
        dlg.close();
        ctx?.handoffToRecord?.(handoff);
      };
    }

    const donateBtn = dlg.querySelector('[data-qs-donate]');
    if (donateBtn && !state.donated && !state.donating) {
      donateBtn.onclick = async () => {
        const cands = Array.isArray(state.result?.candidates) ? state.result.candidates : [];
        const cand = cands[state.selectedIdx] || cands[0] || null;
        state.donating = true;
        paintDialog();
        const res = await window.aiIdentifyLib?.donateStandaloneSample?.({
          file: state.file,
          cleanBlob: state.cleanBlob,
          species: cand?.species_name || '',
          logId: state.logId
        });
        state.donating = false;
        if (res?.ok) {
          state.donated = true;
          window.trackEntryClick?.('ai_home_donate_sample');
          const bonusTxt = res.bonusAdded ? ` · 同時送你今日 +${res.bonusAdded} 次額度！` : '';
          ctx?.toast?.(res.duplicate ? '呢張魚相之前已經收過，多謝支持！' : `多謝貢獻！已加入香港 AI 訓練庫${bonusTxt}`);
        } else {
          ctx?.toast?.(res?.message || '上傳失敗，請稍後再試');
        }
        paintDialog();
      };
    }

    if (!dlg.open) dlg.showModal();
  }

  async function open() {
    window.trackEntryClick?.('ai_home_open');
    if (!ctx?.getUser?.()) {
      showGuestPrompt();
      return;
    }
    resetState();
    paintDialog();
    try {
      await window.aiIdentifyLib?.refreshQuota?.(true);
      if (document.getElementById('ai-quick-scan-dialog')?.open && state.step === 'pick') {
        paintDialog();
      }
    } catch (_) {}
  }

  window.aiQuickScanLib = {
    init(options) { ctx = options || null; },
    open,
    startScan
  };
})();
