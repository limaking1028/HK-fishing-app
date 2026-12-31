/* AI 認魚訓練相片收集模組（獨立於個人記錄與排行榜；僅限 App 內建魚種） */
(function () {
  'use strict';

  const AI_MAX_EDGE = 1024;
  const AI_JPEG_QUALITY = 0.82;
  const MAX_BATCH = 10;
  const DEFAULT_GOAL = 3000;
  const DEFAULT_DAILY_LIMIT = 50;
  const DHASH_DUP_THRESHOLD = 6;
  const UNCLASSIFIED_SPECIES = '待分類';
  const POPCNT4 = [0, 1, 1, 2, 1, 2, 2, 3, 1, 2, 2, 3, 2, 3, 3, 4];

  let ctx = null;
  let statsCache = null;
  let statsPromise = null;

  function computeDHashFromRgba(rgba) {
    if (!rgba || rgba.length < 9 * 8 * 4) return null;
    const gray = new Float32Array(9 * 8);
    for (let i = 0, p = 0; i < 72; i++, p += 4) {
      gray[i] = 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
    }
    let hex = '';
    let nibble = 0;
    let bitCount = 0;
    for (let y = 0; y < 8; y++) {
      const row = y * 9;
      for (let x = 0; x < 8; x++) {
        nibble = (nibble << 1) | (gray[row + x] > gray[row + x + 1] ? 1 : 0);
        bitCount++;
        if (bitCount === 4) {
          hex += nibble.toString(16);
          nibble = 0;
          bitCount = 0;
        }
      }
    }
    return hex.length === 16 ? hex : null;
  }

  function hammingDistanceHex(a, b) {
    const sa = String(a || '').trim().toLowerCase();
    const sb = String(b || '').trim().toLowerCase();
    if (!/^[0-9a-f]{16}$/.test(sa) || !/^[0-9a-f]{16}$/.test(sb)) return 64;
    let dist = 0;
    for (let i = 0; i < 16; i++) {
      dist += POPCNT4[parseInt(sa[i], 16) ^ parseInt(sb[i], 16)];
    }
    return dist;
  }

  async function computeImageDHash(blob) {
    if (!blob || typeof document === 'undefined') return null;
    let bitmap = null;
    let objUrl = null;
    try {
      const canvas = document.createElement('canvas');
      canvas.width = 9;
      canvas.height = 8;
      const c2d = canvas.getContext && canvas.getContext('2d', { willReadFrequently: true });
      if (!c2d) return null;

      if (typeof createImageBitmap === 'function') {
        try {
          bitmap = await createImageBitmap(blob);
          c2d.drawImage(bitmap, 0, 0, 9, 8);
          const imgData = c2d.getImageData(0, 0, 9, 8);
          return computeDHashFromRgba(imgData.data);
        } catch (_) {
          if (bitmap && typeof bitmap.close === 'function') { try { bitmap.close(); } catch (_) {} }
          bitmap = null;
        }
      }

      if (typeof Image === 'function' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
        objUrl = URL.createObjectURL(blob);
        const img = await new Promise((resolve, reject) => {
          const el = new Image();
          el.onload = () => resolve(el);
          el.onerror = () => reject(new Error('DHASH_IMG_ERR'));
          el.src = objUrl;
        });
        c2d.drawImage(img, 0, 0, 9, 8);
        const imgData = c2d.getImageData(0, 0, 9, 8);
        return computeDHashFromRgba(imgData.data);
      }
      return null;
    } catch (_) {
      return null;
    } finally {
      if (bitmap && typeof bitmap.close === 'function') { try { bitmap.close(); } catch (_) {} }
      if (objUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
        try { URL.revokeObjectURL(objUrl); } catch (_) {}
      }
    }
  }

  function isRpcMissingError(err) {
    const code = String(err?.code || '');
    const msg = String(err?.message || '').toLowerCase();
    return code === 'PGRST202' || msg.includes('could not find the function') || msg.includes('does not exist');
  }

  function esc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function builtInSpecies() {
    const list = typeof ctx?.getSpecies === 'function' ? ctx.getSpecies() : [];
    return list.filter(f => f && !f.custom && f.name && f.name !== '其他');
  }

  function formatNum(n) {
    return (Number(n) || 0).toLocaleString('zh-HK');
  }

  async function fetchStats(force) {
    if (!ctx?.sb) return statsCache || { total_count: 0, goal_count: DEFAULT_GOAL, my_count: 0, daily_limit: DEFAULT_DAILY_LIMIT, daily_remaining: DEFAULT_DAILY_LIMIT, species_counts: {} };
    if (!force && statsCache) return statsCache;
    if (!force && statsPromise) return statsPromise;
    statsPromise = (async () => {
      try {
        const { data, error } = await ctx.sb.rpc('ai_fish_samples_stats');
        if (!error && data && typeof data === 'object') {
          statsCache = {
            total_count: Number(data.total_count) || 0,
            goal_count: Number(data.goal_count) || DEFAULT_GOAL,
            my_count: Number(data.my_count) || 0,
            daily_limit: Number(data.daily_limit) || DEFAULT_DAILY_LIMIT,
            daily_remaining: Number.isFinite(Number(data.daily_remaining)) ? Number(data.daily_remaining) : DEFAULT_DAILY_LIMIT,
            species_counts: data.species_counts && typeof data.species_counts === 'object' ? data.species_counts : {}
          };
          return statsCache;
        }
      } catch (_) {}
      return statsCache || { total_count: 0, goal_count: DEFAULT_GOAL, my_count: 0, daily_limit: DEFAULT_DAILY_LIMIT, daily_remaining: DEFAULT_DAILY_LIMIT, species_counts: {} };
    })().finally(() => { statsPromise = null; });
    return statsPromise;
  }

  function getStageProgress(total, overallGoal) {
    const goal = Math.max(1, Number(overallGoal) || DEFAULT_GOAL);
    const n = Math.max(0, Number(total) || 0);
    let label = '第一階段';
    let target = Math.min(500, goal);
    if (n >= goal) {
      label = '目標達成';
      target = goal;
    } else if (n >= 1500) {
      label = '最終階段';
      target = goal;
    } else if (n >= 500) {
      label = '第二階段';
      target = Math.min(1500, goal);
    }
    const pct = Math.min(100, Math.round((n / Math.max(1, target)) * 100));
    const barW = n > 0 ? Math.max(4, pct) : 0;
    return { label, target, pct, barW };
  }

  function paintHomeCard(card, stats) {
    if (!card || !card.isConnected) return;
    const total = Number(stats?.total_count) || 0;
    const goal = Number(stats?.goal_count) || DEFAULT_GOAL;
    const stage = getStageProgress(total, goal);
    const countEl = card.querySelector('.ai-home-count');
    const barEl = card.querySelector('.ai-home-bar-fill');
    if (countEl) countEl.innerHTML = `${stage.label}：已收集 <strong>${formatNum(total)}</strong> / ${formatNum(stage.target)} 張`;
    if (barEl) barEl.style.width = `${stage.barW}%`;
  }

  function homeCardHtml() {
    const total = Number(statsCache?.total_count) || 0;
    const goal = Number(statsCache?.goal_count) || DEFAULT_GOAL;
    const stage = getStageProgress(total, goal);
    return `<section id="home-ai-collector" class="ui-glass-card ai-home-card" aria-label="共建香港專用 AI 認魚系統">
      <div class="ai-home-title-wrap">
        <span class="ai-home-badge">AI 共創計劃</span>
        <strong class="ai-home-title">共建香港專用 AI 認魚系統</strong>
      </div>
      <div class="ai-home-callout">
        <strong class="ai-home-callout-main">以前影落嘅舊魚相都上得！</strong>
        <span class="ai-home-callout-sub">唔使即場影 · 唔限年份 · 相片絕不公開</span>
      </div>
      <div class="ai-home-progress">
        <span class="ai-home-count">${stage.label}：已收集 <strong>${formatNum(total)}</strong> / ${formatNum(stage.target)} 張</span>
        <div class="ai-home-bar" aria-hidden="true"><span class="ai-home-bar-fill" style="width:${stage.barW}%"></span></div>
      </div>
      <button type="button" class="btn btn-primary ai-home-btn" onclick="window.aiCollectorLib && window.aiCollectorLib.open()">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/></svg>
        <span>由手機相簿揀舊相上傳</span>
        <span class="ai-home-btn-arrow" aria-hidden="true">›</span>
      </button>
      <p class="ai-home-trip-hint">✨ 記錄魚獲已支援 AI 自動認魚（每日免費 5 次）</p>
    </section>`;
  }

  async function hydrateHomeCard(view) {
    const card = (view || document).querySelector('#home-ai-collector');
    if (!card) return;
    const stats = await fetchStats(false);
    paintHomeCard(card, stats);
  }

  function getDialog() {
    let dlg = document.getElementById('ai-collector-dialog');
    if (!dlg) {
      dlg = document.createElement('dialog');
      dlg.id = 'ai-collector-dialog';
      dlg.className = 'ui-glass-card com-dialog ai-col-dialog';
      dlg.setAttribute('aria-label', '共建香港專用 AI 認魚系統');
      dlg.addEventListener('click', e => { if (e.target === dlg) dlg.close(); });
      document.body.appendChild(dlg);
    }
    return dlg;
  }

  function safeSlug(str) {
    let h = 0;
    for (let i = 0; i < str.length; i++) h = ((h << 5) - h + str.charCodeAt(i)) | 0;
    return 'sp_' + Math.abs(h).toString(36);
  }

  async function open(preselectedSpecies) {
    if (!ctx?.getUser?.()) {
      if (typeof window.promptGuestLogin === 'function') window.promptGuestLogin('貢獻魚相幫 AI 認魚');
      else ctx?.toast?.('請先登入先可以貢獻魚相');
      return;
    }
    const dlg = getDialog();
    const speciesList = builtInSpecies();
    const validNames = new Set(speciesList.map(f => f.name));
    let selectedSpecies = validNames.has(preselectedSpecies) ? preselectedSpecies : '';
    let selectedFiles = [];
    let previewUrls = [];
    let uploading = false;

    const cleanupPreviews = () => {
      previewUrls.forEach(u => { try { URL.revokeObjectURL(u); } catch (_) {} });
      previewUrls = [];
    };

    const stats = await fetchStats(true);

    function renderModal(currentStats, successMsg) {
      cleanupPreviews();
      const total = Number(currentStats?.total_count) || 0;
      const goal = Number(currentStats?.goal_count) || DEFAULT_GOAL;
      const mine = Number(currentStats?.my_count) || 0;
      const remaining = Number.isFinite(Number(currentStats?.daily_remaining)) ? Number(currentStats.daily_remaining) : DEFAULT_DAILY_LIMIT;
      const stage = getStageProgress(total, goal);

      const presetFish = selectedSpecies ? speciesList.find(f => f.name === selectedSpecies) : null;
      const presetBanner = presetFish
        ? `<div class="ai-col-preset-bar">
            <span>已帶入圖鑑魚種：<strong>${esc(presetFish.displayName || presetFish.name)}</strong></span>
            <button type="button" class="ai-col-preset-clear" id="ai-col-clear-species">不限魚種</button>
          </div>`
        : '';

      dlg.innerHTML = `<div class="ai-col-shell">
        <div class="ai-col-head">
          <h2>共建香港專用 AI 認魚系統</h2>
          <button type="button" class="ai-col-close" data-close aria-label="關閉">關閉</button>
        </div>
        <div class="com-dialog-body ai-col-body">
          <div class="ai-col-intro ai-col-points">
            <div class="ai-col-point"><strong>✓ 以前影落嘅舊魚相都得</strong></div>
            <div class="ai-col-point"><strong>✓ 唔使手動揀魚種，由釣港後台統一分類</strong></div>
            <div class="ai-col-point"><strong>✓ 相片只作 AI 訓練，絕不公開</strong></div>
          </div>

          <div class="ai-col-stats-box">
            <div class="ai-col-stats-line">
              <span class="ai-col-stats-lbl">全港已收集</span>
              <span class="ai-col-stats-val"><strong class="ai-col-total-num">${formatNum(total)}</strong> / ${formatNum(stage.target)} 張</span>
            </div>
            <div class="ai-col-stats-line ai-col-mine">
              <span class="ai-col-stats-lbl">你已貢獻</span>
              <span class="ai-col-stats-val"><strong class="ai-col-mine-num">${formatNum(mine)}</strong> 張</span>
            </div>
            <div class="ai-home-bar" aria-hidden="true"><span class="ai-home-bar-fill" style="width:${stage.barW}%"></span></div>
          </div>

          ${successMsg ? `<div class="ai-col-success" role="status">${esc(successMsg)}</div>` : ''}
          ${presetBanner}

          <div class="ai-col-step">
            <div class="ai-col-label-row">
              <span class="ai-col-label">揀魚相（舊相都得，最多 ${MAX_BATCH} 張）</span>
              <span class="ai-col-quota">今日剩餘 ${remaining} 張</span>
            </div>
            <label class="ai-col-picker" for="ai-col-files">
              <input type="file" id="ai-col-files" accept="image/*" multiple hidden>
              <span class="ai-col-picker-title">點呢度從手機相簿揀魚相</span>
              <span class="ai-col-picker-sub">清晰見到魚身就得，支援一次多選不同魚種</span>
            </label>
            <div id="ai-col-previews" class="ai-col-previews"></div>
          </div>

          <p id="ai-col-err" class="ai-col-err" role="alert"></p>
          <p class="ai-col-privacy">相片僅用於訓練釣港 AI 識別香港魚種，系統會自動移除定位資料，不會公開顯示，亦不會影響個人記錄或排行榜。</p>
        </div>
        <div class="com-dialog-actions ai-col-actions">
          <button type="button" class="btn btn-outline" data-close>稍後再傳</button>
          <button type="button" class="btn btn-primary" id="ai-col-submit" ${remaining <= 0 ? 'disabled' : ''}>提交相片</button>
        </div>
      </div>`;

      const clearSpeciesBtn = dlg.querySelector('#ai-col-clear-species');
      const filesEl = dlg.querySelector('#ai-col-files');
      const previewsEl = dlg.querySelector('#ai-col-previews');
      const errEl = dlg.querySelector('#ai-col-err');
      const submitBtn = dlg.querySelector('#ai-col-submit');

      if (clearSpeciesBtn) {
        clearSpeciesBtn.onclick = () => {
          selectedSpecies = '';
          renderModal(currentStats, successMsg);
        };
      }

      function renderPreviews() {
        cleanupPreviews();
        if (!selectedFiles.length) {
          previewsEl.innerHTML = '';
          return;
        }
        previewsEl.innerHTML = selectedFiles.map((f, i) => {
          const url = URL.createObjectURL(f);
          previewUrls.push(url);
          return `<div class="ai-col-thumb">
            <img src="${url}" alt="已選相片 ${i + 1}">
            <button type="button" class="ai-col-thumb-rm" data-rm="${i}" aria-label="移除">×</button>
          </div>`;
        }).join('');
        previewsEl.querySelectorAll('[data-rm]').forEach(btn => {
          btn.onclick = () => {
            const idx = Number(btn.dataset.rm);
            selectedFiles.splice(idx, 1);
            renderPreviews();
          };
        });
      }

      dlg.querySelectorAll('[data-close]').forEach(b => {
        b.onclick = () => { cleanupPreviews(); dlg.close(); };
      });

      const addIncomingFiles = (incoming) => {
        const valid = (incoming || []).filter(f => /^image\//i.test(f.type || '') || /\.(jpe?g|png|webp|heic)$/i.test(f.name || ''));
        if (!valid.length) return;
        const cap = Math.min(MAX_BATCH, Math.max(0, remaining));
        selectedFiles = selectedFiles.concat(valid).slice(0, cap);
        errEl.textContent = '';
        renderPreviews();
      };

      const pickerLabel = dlg.querySelector('.ai-col-picker');
      if (pickerLabel && typeof window.hkfPickAlbumPhotos === 'function') {
        pickerLabel.addEventListener('click', async (ev) => {
          if (window.Capacitor?.getPlatform?.() !== 'ios' || !window.Capacitor?.Plugins?.Camera) return;
          ev.preventDefault();
          const cap = Math.max(1, Math.min(MAX_BATCH, Math.max(0, remaining) - selectedFiles.length));
          const picked = await window.hkfPickAlbumPhotos({ multiple: true, limit: cap });
          if (picked === undefined) { filesEl.click(); return; }
          addIncomingFiles(picked);
        });
      }

      filesEl.onchange = () => {
        const incoming = Array.from(filesEl.files || []);
        filesEl.value = '';
        addIncomingFiles(incoming);
      };

      submitBtn.onclick = async () => {
        if (uploading) return;
        errEl.textContent = '';
        const submitSpecies = (selectedSpecies && validNames.has(selectedSpecies))
          ? selectedSpecies
          : UNCLASSIFIED_SPECIES;
        if (!selectedFiles.length) {
          errEl.textContent = '請至少選擇 1 張魚獲相片。';
          return;
        }
        if (selectedFiles.length > remaining) {
          errEl.textContent = `今日剩餘額度為 ${remaining} 張，請減少選取數量。`;
          return;
        }
        const user = ctx.getUser();
        if (!user?.id) { errEl.textContent = '請先登入。'; return; }

        uploading = true;
        submitBtn.disabled = true;
        const uploadedPaths = [];
        const uploadedHashes = [];
        try {
          // 1. 先壓縮去 EXIF 並計算 64-bit 視覺指紋，順便在同批內篩走重複相
          const prepared = [];
          const seenBatchHashes = [];
          let skippedDupCount = 0;

          for (let i = 0; i < selectedFiles.length; i++) {
            submitBtn.textContent = `檢查相片中（${i + 1}/${selectedFiles.length}）…`;
            const clean = await ctx.stripImageMeta(selectedFiles[i], { maxEdge: AI_MAX_EDGE, quality: AI_JPEG_QUALITY });
            const dhash = await computeImageDHash(clean);
            if (dhash && seenBatchHashes.some(h => hammingDistanceHex(dhash, h) <= DHASH_DUP_THRESHOLD)) {
              skippedDupCount++;
              continue;
            }
            if (dhash) seenBatchHashes.push(dhash);
            prepared.push({ clean, dhash });
          }

          // 2. 與資料庫內用戶過往所有已交樣本（含首頁及行程收集）比對，重複相直接跳過唔上載 Storage
          const toUpload = [];
          const hashableIdx = [];
          const hashList = [];
          prepared.forEach((item, idx) => {
            if (item.dhash) {
              hashableIdx.push(idx);
              hashList.push(item.dhash);
            }
          });

          const serverDupSet = new Set();
          if (hashList.length) {
            submitBtn.textContent = '檢查是否重複相片…';
            try {
              const { data: dupRes, error: dupErr } = await ctx.sb.rpc('ai_fish_samples_check_duplicates', {
                p_hashes: hashList
              });
              if (!dupErr && Array.isArray(dupRes?.duplicate_indices)) {
                dupRes.duplicate_indices.forEach(di => {
                  const origIdx = hashableIdx[Number(di)];
                  if (Number.isInteger(origIdx)) serverDupSet.add(origIdx);
                });
              }
            } catch (_) {}
          }

          prepared.forEach((item, idx) => {
            if (serverDupSet.has(idx)) skippedDupCount++;
            else toUpload.push(item);
          });

          if (!toUpload.length) {
            errEl.textContent = selectedFiles.length > 1
              ? '你揀嘅相片全部之前已經交過（或與已交魚相太相似），請揀未交過嘅新魚相再提交！'
              : '呢張相之前已經交過（或與已交魚相太相似），請揀一張未交過嘅新魚相再提交！';
            submitBtn.disabled = false;
            submitBtn.textContent = '提交相片';
            return;
          }

          // 3. 只上載確認為新相的檔案
          const slug = submitSpecies === UNCLASSIFIED_SPECIES ? 'unclassified' : safeSlug(submitSpecies);
          for (let i = 0; i < toUpload.length; i++) {
            submitBtn.textContent = `上載中（${i + 1}/${toUpload.length}）…`;
            const item = toUpload[i];
            const baseName = `${Date.now()}_${i}_${Math.random().toString(36).slice(2, 7)}`;
            const path = `${user.id}/${slug}/${baseName}.jpg`;
            const { error: upErr } = await ctx.sb.storage.from('ai-fish-samples').upload(path, item.clean, {
              cacheControl: '31536000', upsert: false, contentType: item.clean.type || 'image/jpeg'
            });
            if (upErr) throw upErr;
            ctx.stripImageMeta(item.clean, { maxEdge: 480, quality: 0.78, format: 'image/webp' })
              .then(thumb => {
                const ext = thumb.type === 'image/webp' ? 'webp' : 'jpg';
                return ctx.sb.storage.from('ai-fish-samples').upload(`${user.id}/thumbs/${slug}/${baseName}.${ext}`, thumb, {
                  cacheControl: '31536000', upsert: true, contentType: thumb.type || 'image/webp'
                });
              })
              .catch(() => {});
            uploadedPaths.push(path);
            uploadedHashes.push(item.dhash || '');
          }

          submitBtn.textContent = '記錄中…';
          let { data: res, error: rpcErr } = await ctx.sb.rpc('ai_fish_samples_submit_v2', {
            p_species: submitSpecies,
            p_paths: uploadedPaths,
            p_hashes: uploadedHashes
          });
          if (rpcErr && isRpcMissingError(rpcErr)) {
            ({ data: res, error: rpcErr } = await ctx.sb.rpc('ai_fish_samples_submit', {
              p_species: submitSpecies,
              p_paths: uploadedPaths
            }));
          }
          if (rpcErr) throw rpcErr;
          if (res && typeof res === 'object') {
            statsCache = {
              total_count: Number(res.total_count) || 0,
              goal_count: Number(res.goal_count) || DEFAULT_GOAL,
              my_count: Number(res.my_count) || 0,
              daily_limit: Number(res.daily_limit) || DEFAULT_DAILY_LIMIT,
              daily_remaining: Number.isFinite(Number(res.daily_remaining)) ? Number(res.daily_remaining) : remaining,
              species_counts: res.species_counts && typeof res.species_counts === 'object' ? res.species_counts : {}
            };
          }
          paintHomeCard(document.getElementById('home-ai-collector'), statsCache);
          const countAdded = Number(res?.inserted) || uploadedPaths.length;
          const totalSkipped = skippedDupCount + (Number(res?.skipped_duplicates) || 0);
          const dupNote = totalSkipped > 0 ? `（已自動略過 ${totalSkipped} 張重複相片）` : '';
          selectedFiles = [];
          const bonusAdded = window.aiIdentifyLib && typeof window.aiIdentifyLib.onSampleContributed === 'function'
            ? await window.aiIdentifyLib.onSampleContributed()
            : false;
          const bonusSuffix = bonusAdded ? ` · 同時已為你今日 AI 認魚加碼 +${bonusAdded} 次！` : '';
          const speciesTag = submitSpecies === UNCLASSIFIED_SPECIES ? '' : `「${submitSpecies}」`;
          ctx.toast?.(`多謝貢獻！已提交 ${countAdded} 張${speciesTag}訓練魚相${dupNote}${bonusSuffix}`);
          renderModal(statsCache, `✓ 多謝你！已成功提交 ${countAdded} 張${speciesTag || '魚相'}${dupNote}，全港累計 ${formatNum(statsCache?.total_count)} 張${bonusSuffix}。可以繼續上載其他舊相！`);
        } catch (err) {
          const msg = String(err?.message || '');
          if (msg.includes('AI_SAMPLE_DUPLICATE')) {
            errEl.textContent = selectedFiles.length > 1
              ? '你揀嘅相片全部之前已經交過（或與已交魚相太相似），請揀未交過嘅新魚相再提交！'
              : '呢張相之前已經交過（或與已交魚相太相似），請揀一張未交過嘅新魚相再提交！';
          } else if (msg.includes('AI_SAMPLE_DAILY_LIMIT')) {
            errEl.textContent = `今日已達上限（${currentStats?.daily_limit || DEFAULT_DAILY_LIMIT} 張／日），聽日再繼續！`;
          } else if (msg.includes('AI_SAMPLE_BAD_SPECIES')) {
            errEl.textContent = '只限提交釣港內建魚種。';
          } else {
            errEl.textContent = '上載失敗，請檢查網絡後再試。';
          }
          submitBtn.disabled = false;
          submitBtn.textContent = '提交相片';
        } finally {
          uploading = false;
        }
      };

      renderPreviews();
    }

    renderModal(stats, '');
    if (!dlg.open) dlg.showModal();
  }

  window.aiCollectorLib = {
    init(options) { ctx = options; },
    homeCardHtml,
    hydrateHomeCard,
    open,
    computeImageDHash,
    computeDHashFromRgba,
    hammingDistanceHex,
    resetCache() { statsCache = null; }
  };
})();
