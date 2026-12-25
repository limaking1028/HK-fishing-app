/* AI 認魚訓練相片收集模組（獨立於個人記錄與排行榜；僅限 App 內建魚種） */
(function () {
  'use strict';

  const AI_MAX_EDGE = 1024;
  const AI_JPEG_QUALITY = 0.82;
  const MAX_BATCH = 10;
  const DEFAULT_GOAL = 3000;
  const DEFAULT_DAILY_LIMIT = 30;

  let ctx = null;
  let statsCache = null;
  let statsPromise = null;

  function esc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function builtInSpecies() {
    const list = typeof ctx?.getSpecies === 'function' ? ctx.getSpecies() : [];
    return list.filter(f => f && !f.custom && !f.unidentified && f.name && f.name !== '其他');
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

  function paintHomeCard(card, stats) {
    if (!card || !card.isConnected) return;
    const total = Number(stats?.total_count) || 0;
    const goal = Number(stats?.goal_count) || DEFAULT_GOAL;
    const pct = Math.min(100, Math.round((total / Math.max(1, goal)) * 100));
    const countEl = card.querySelector('.ai-home-count');
    const barEl = card.querySelector('.ai-home-bar-fill');
    const metaEl = card.querySelector('.ai-home-meta');
    if (countEl) countEl.textContent = `已收集 ${formatNum(total)} 張`;
    if (barEl) barEl.style.width = `${Math.max(total > 0 ? 3 : 0, pct)}%`;
    if (metaEl) metaEl.textContent = `目標 ${formatNum(goal)} 張（${pct}%）· 舊魚相都傳得，2 步幫 AI 認魚更準`;
  }

  function homeCardHtml() {
    const total = Number(statsCache?.total_count) || 0;
    const goal = Number(statsCache?.goal_count) || DEFAULT_GOAL;
    const pct = Math.min(100, Math.round((total / Math.max(1, goal)) * 100));
    return `<section id="home-ai-collector" class="ui-glass-card ai-home-card" aria-label="共建釣港 AI 認魚">
      <div class="ai-home-top">
        <div class="ai-home-title-wrap">
          <strong class="ai-home-title">共建釣港 AI 認魚</strong>
          <span class="ai-home-count">已收集 ${formatNum(total)} 張</span>
        </div>
        <button type="button" class="btn btn-primary ai-home-btn" onclick="window.aiCollectorLib && window.aiCollectorLib.open()">貢獻魚相</button>
      </div>
      <div class="ai-home-bar" aria-hidden="true"><span class="ai-home-bar-fill" style="width:${Math.max(total > 0 ? 3 : 0, pct)}%"></span></div>
      <p class="ai-home-meta">目標 ${formatNum(goal)} 張（${pct}%）· 舊魚相都傳得，2 步幫 AI 認魚更準</p>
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
      dlg.setAttribute('aria-label', '貢獻 AI 認魚相片');
      dlg.addEventListener('click', e => { if (e.target === dlg) dlg.close(); });
      document.body.appendChild(dlg);
    }
    return dlg;
  }

  function urgentSpeciesList(speciesList, countsMap) {
    return speciesList
      .map(f => ({ name: f.name, label: f.displayName || f.name, count: Number(countsMap?.[f.name]) || 0 }))
      .sort((a, b) => a.count - b.count)
      .slice(0, 6);
  }

  function safeSlug(str) {
    let h = 0;
    for (let i = 0; i < str.length; i++) h = ((h << 5) - h + str.charCodeAt(i)) | 0;
    return 'sp_' + Math.abs(h).toString(36);
  }

  async function open(preselectedSpecies) {
    if (!ctx?.getUser?.()) {
      ctx?.toast?.('請先登入先可以貢獻魚相');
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
      const pct = Math.min(100, Math.round((total / Math.max(1, goal)) * 100));
      const urgent = urgentSpeciesList(speciesList, currentStats?.species_counts);

      dlg.innerHTML = `<div class="ai-col-shell">
        <div class="ai-col-head">
          <h2>共建釣港 AI 認魚</h2>
          <button type="button" class="ai-col-close" data-close aria-label="關閉">關閉</button>
        </div>
        <div class="com-dialog-body ai-col-body">
          <div class="ai-col-stats-box">
            <div class="ai-col-stats-row">
              <span>全港已收集 <strong class="ai-col-total-num">${formatNum(total)}</strong> / ${formatNum(goal)} 張</span>
              <span class="ai-col-mine">你已貢獻 <strong>${formatNum(mine)}</strong> 張</span>
            </div>
            <div class="ai-home-bar" aria-hidden="true"><span class="ai-home-bar-fill" style="width:${Math.max(total > 0 ? 3 : 0, pct)}%"></span></div>
          </div>

          ${successMsg ? `<div class="ai-col-success" role="status">${esc(successMsg)}</div>` : ''}

          <div class="ai-col-step">
            <label class="ai-col-label" for="ai-col-search">1. 揀魚種（只限釣港內建魚種）</label>
            <div class="ai-col-urgent-wrap">
              <span class="ai-col-sub">急需相片：</span>
              <div class="ai-col-chips">
                ${urgent.map(u => `<button type="button" class="ai-col-chip${selectedSpecies === u.name ? ' is-active' : ''}" data-species="${esc(u.name)}">${esc(u.label)} <small>(${u.count})</small></button>`).join('')}
              </div>
            </div>
            <input type="search" id="ai-col-search" class="ai-col-input" placeholder="搜尋魚種名稱（例如：黃腳立、紅衫、石斑）" autocomplete="off">
            <select id="ai-col-select" class="ai-col-input" aria-label="選擇魚種">
              <option value="">請選擇魚種</option>
              ${speciesList.map(f => `<option value="${esc(f.name)}"${selectedSpecies === f.name ? ' selected' : ''}>${esc(f.displayName || f.name)}</option>`).join('')}
            </select>
          </div>

          <div class="ai-col-step">
            <div class="ai-col-label-row">
              <span class="ai-col-label">2. 揀相提交（舊相都得，最多 ${MAX_BATCH} 張）</span>
              <span class="ai-col-quota">今日剩餘 ${remaining} 張</span>
            </div>
            <label class="ai-col-picker" for="ai-col-files">
              <input type="file" id="ai-col-files" accept="image/*" multiple hidden>
              <span class="ai-col-picker-title">點擊選擇魚獲相片</span>
              <span class="ai-col-picker-sub">建議清晰見到魚身，支援一次多選</span>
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

      const searchEl = dlg.querySelector('#ai-col-search');
      const selectEl = dlg.querySelector('#ai-col-select');
      const filesEl = dlg.querySelector('#ai-col-files');
      const previewsEl = dlg.querySelector('#ai-col-previews');
      const errEl = dlg.querySelector('#ai-col-err');
      const submitBtn = dlg.querySelector('#ai-col-submit');

      function syncChips() {
        dlg.querySelectorAll('.ai-col-chip').forEach(btn => {
          btn.classList.toggle('is-active', btn.dataset.species === selectedSpecies);
        });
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

      dlg.querySelectorAll('.ai-col-chip').forEach(btn => {
        btn.onclick = () => {
          selectedSpecies = btn.dataset.species || '';
          selectEl.value = selectedSpecies;
          syncChips();
          errEl.textContent = '';
        };
      });

      searchEl.oninput = () => {
        const q = searchEl.value.trim().toLowerCase();
        const filtered = q
          ? speciesList.filter(f => String(f.name).toLowerCase().includes(q) || String(f.displayName || '').toLowerCase().includes(q))
          : speciesList;
        selectEl.innerHTML = `<option value="">請選擇魚種${q ? `（符合 ${filtered.length} 種）` : ''}</option>`
          + filtered.map(f => `<option value="${esc(f.name)}"${selectedSpecies === f.name ? ' selected' : ''}>${esc(f.displayName || f.name)}</option>`).join('');
        if (filtered.length === 1) {
          selectedSpecies = filtered[0].name;
          selectEl.value = selectedSpecies;
          syncChips();
        }
      };

      selectEl.onchange = () => {
        selectedSpecies = selectEl.value;
        syncChips();
        errEl.textContent = '';
      };

      filesEl.onchange = () => {
        const incoming = Array.from(filesEl.files || []).filter(f => /^image\//i.test(f.type || '') || /\.(jpe?g|png|webp|heic)$/i.test(f.name || ''));
        filesEl.value = '';
        if (!incoming.length) return;
        const cap = Math.min(MAX_BATCH, Math.max(0, remaining));
        selectedFiles = selectedFiles.concat(incoming).slice(0, cap);
        errEl.textContent = '';
        renderPreviews();
      };

      submitBtn.onclick = async () => {
        if (uploading) return;
        errEl.textContent = '';
        if (!selectedSpecies || !validNames.has(selectedSpecies)) {
          errEl.textContent = '請先揀選 App 內建嘅魚種。';
          return;
        }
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
        try {
          const slug = safeSlug(selectedSpecies);
          for (let i = 0; i < selectedFiles.length; i++) {
            submitBtn.textContent = `壓縮並上載中（${i + 1}/${selectedFiles.length}）…`;
            const clean = await ctx.stripImageMeta(selectedFiles[i], { maxEdge: AI_MAX_EDGE, quality: AI_JPEG_QUALITY });
            const path = `${user.id}/${slug}/${Date.now()}_${i}_${Math.random().toString(36).slice(2, 7)}.jpg`;
            const { error: upErr } = await ctx.sb.storage.from('ai-fish-samples').upload(path, clean, {
              cacheControl: '31536000', upsert: false, contentType: clean.type || 'image/jpeg'
            });
            if (upErr) throw upErr;
            uploadedPaths.push(path);
          }
          submitBtn.textContent = '記錄中…';
          const { data: res, error: rpcErr } = await ctx.sb.rpc('ai_fish_samples_submit', {
            p_species: selectedSpecies,
            p_paths: uploadedPaths
          });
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
          const countAdded = uploadedPaths.length;
          const speciesDone = selectedSpecies;
          selectedFiles = [];
          ctx.toast?.(`多謝貢獻！已提交 ${countAdded} 張「${speciesDone}」訓練相片`);
          renderModal(statsCache, `✓ 多謝你！已成功提交 ${countAdded} 張「${speciesDone}」，全港累計 ${formatNum(statsCache?.total_count)} 張。可以繼續揀另一種魚！`);
        } catch (err) {
          const msg = String(err?.message || '');
          if (msg.includes('AI_SAMPLE_DAILY_LIMIT')) errEl.textContent = '今日已達上限（30 張／日），聽日再繼續！';
          else if (msg.includes('AI_SAMPLE_BAD_SPECIES')) errEl.textContent = '只限提交釣港內建魚種。';
          else errEl.textContent = '上載失敗，請檢查網絡後再試。';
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
    resetCache() { statsCache = null; }
  };
})();
